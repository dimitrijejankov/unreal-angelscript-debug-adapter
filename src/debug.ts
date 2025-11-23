/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 * Modified for standalone debug adapter use.
 *--------------------------------------------------------*/

import {
  Logger,
  logger,
  LoggingDebugSession,
  InitializedEvent,
  TerminatedEvent,
  StoppedEvent,
  BreakpointEvent,
  OutputEvent,
  ContinuedEvent,
  Thread,
  StackFrame,
  Scope,
  Source,
  Handles,
  Breakpoint,
} from "vscode-debugadapter";

import { DebugProtocol } from "vscode-debugprotocol";
import { basename } from "path";
import * as path from "path";
import * as fs from "fs";

import * as unreal from "./unreal-debugclient";

const { Subject } = require("await-notify");

interface LaunchRequestArguments extends DebugProtocol.LaunchRequestArguments {
  trace?: boolean;
  port?: number;
  hostname?: string;
}

interface ASBreakpoint {
  id: number;
  line: number;
}

interface ASDebugVariable {
  name: string;
  value: string;
  type: string;
  address: bigint;
  valueSize: number;
  bHasMembers: boolean;
}

interface ASDataBreakpoint {
  id: number;
  variable: ASDebugVariable;
}

export class ASDebugSession extends LoggingDebugSession {
  // we don't support multiple threads, so we can use a hardcoded ID for the default thread
  private static THREAD_ID = 1;

  private static SUPPORTED_DATA_BREAKPOINT_COUNT = 4;

  private breakpoints = new Map<string, ASBreakpoint[]>();
  private dataBreakpoints = new Map<string, ASDataBreakpoint>();
  private nextBreakpointId = 1;

  private variableStore = new Map<string, ASDebugVariable>();
  private _variableHandles = new Handles<string>();

  private _configurationDone = new Subject();

  private _rootPaths = this.gatherRootPaths();

  hostname = "127.0.0.1";
  port = 27099;

  // Version of this debug adapter.
  debugAdapterVersion = 2;

  // Version of the Unreal Angelscript Debug Server we attach to.
  // Received during the DebugServerVersion event
  debugServerVersion = 0;

  public constructor() {
    super("angelscript-debug");

    this.setDebuggerLinesStartAt1(true);
    this.setDebuggerColumnsStartAt1(true);

    unreal.events.removeAllListeners();
    unreal.events.on("CallStack", (msg: unreal.Message) => {
      this.receiveCallStack(msg);
    });

    unreal.events.on("Stopped", (msg: unreal.Message) => {
      this.receiveStopped(msg);
    });

    unreal.events.on("Continued", (msg: unreal.Message) => {
      this.receiveContinued();
    });

    unreal.events.on("Variables", (msg: unreal.Message) => {
      this.receiveVariables(msg);
    });

    unreal.events.on("Evaluate", (msg: unreal.Message) => {
      this.receiveEvaluate(msg);
    });

    unreal.events.on("BreakFilters", (msg: unreal.Message) => {
      this.receiveBreakFilters(msg);
    });

    unreal.events.on("Closed", () => {
      this.receiveClosed();
    });

    unreal.events.on("SetBreakpoint", (msg: unreal.Message) => {
      this.receiveBreakpoint(msg);
    });

    unreal.events.on("ClearDataBreakpoints", (msg: unreal.Message) => {
      this.receiveClearDataBreakpoints(msg);
    });

    unreal.events.on("DebugServerVersion", (msg: unreal.Message) => {
      this.receiveDebugVersion(msg);
    });
  }

  waitingInitializeResponse!: DebugProtocol.InitializeResponse;
  private _initTimeout: NodeJS.Timeout | null = null;

  protected initializeRequest(
    response: DebugProtocol.InitializeResponse,
    args: DebugProtocol.InitializeRequestArguments,
  ): void {
    console.error(
      `[DAP] initializeRequest called, connecting to ${this.hostname}:${this.port}`,
    );
    response.body = response.body || {};

    response.body.supportsConfigurationDoneRequest = true;
    response.body.supportsEvaluateForHovers = true;
    response.body.supportsExceptionInfoRequest = true;
    response.body.supportsDataBreakpoints = true;

    this.waitingInitializeResponse = response;

    // Set a timeout for the initialize request
    this._initTimeout = setTimeout(() => {
      console.error(`[DAP] Timeout waiting for Unreal Engine response`);
      if (this.waitingInitializeResponse) {
        // Send response anyway with basic capabilities
        this.waitingInitializeResponse.body!.exceptionBreakpointFilters = [];
        this.sendResponse(this.waitingInitializeResponse);
        this.sendEvent(new InitializedEvent());
      }
    }, 5000);

    unreal.connect(this.hostname, this.port);
    console.error(`[DAP] Connected, sending RequestBreakFilters`);
    unreal.sendRequestBreakFilters();

    console.error(`[DAP] Waiting for BreakFilters response from Unreal`);
  }

  receiveBreakFilters(msg: unreal.Message): void {
    console.error(`[DAP] receiveBreakFilters called`);
    // Clear the timeout since we got a response
    if (this._initTimeout) {
      clearTimeout(this._initTimeout);
      this._initTimeout = null;
    }
    if (!this.waitingInitializeResponse.body) {
      this.waitingInitializeResponse.body = {};
    }
    this.waitingInitializeResponse.body.exceptionBreakpointFilters = [];
    let count = msg.readInt();
    for (let i = 0; i < count; ++i) {
      let filter = msg.readString();
      let filterTitle = msg.readString();

      this.waitingInitializeResponse.body.exceptionBreakpointFilters!.push(<
        DebugProtocol.ExceptionBreakpointsFilter
      >{
        filter: filter,
        label: filterTitle,
        default: true,
      });
    }

    unreal.disconnect();

    this.sendResponse(this.waitingInitializeResponse);

    this.sendEvent(new InitializedEvent());
  }

  protected configurationDoneRequest(
    response: DebugProtocol.ConfigurationDoneResponse,
    args: DebugProtocol.ConfigurationDoneArguments,
  ): void {
    super.configurationDoneRequest(response, args);
    this._configurationDone.notify();
  }

  protected async launchRequest(
    response: DebugProtocol.LaunchResponse,
    args: LaunchRequestArguments,
  ) {
    console.error(
      `[DAP] launchRequest called with args:`,
      JSON.stringify(args),
    );
    logger.setup(
      args.trace ? Logger.LogLevel.Verbose : Logger.LogLevel.Stop,
      false,
    );

    let hostname = args.hostname ?? this.hostname;
    let port = args.port !== undefined && args.port > 0 ? args.port : this.port;

    console.error(
      `[DAP] Connecting to Unreal at ${hostname}:${port} for debugging`,
    );
    unreal.connect(hostname, port);
    unreal.sendStartDebugging(this.debugAdapterVersion);
    console.error(`[DAP] Sent StartDebugging command`);

    for (let clientPath of this.breakpoints.keys()) {
      let breakpointList = this.getBreakpointList(clientPath);
      if (breakpointList.length != 0) {
        const debugPath = this.convertClientPathToDebugger(clientPath);
        const moduleName = this.GetModuleNameForFilepath(debugPath);

        unreal.clearBreakpoints(debugPath, moduleName);

        for (let breakpoint of breakpointList) {
          unreal.setBreakpoint(
            breakpoint.id,
            debugPath,
            breakpoint.line,
            moduleName,
          );
        }
      }
    }

    await this._configurationDone.wait(1000);

    this.sendResponse(response);
  }

  protected async attachRequest(
    response: DebugProtocol.AttachResponse,
    args: LaunchRequestArguments,
  ) {
    console.error(`[DAP] attachRequest called, delegating to launchRequest`);
    // Attach is the same as launch for this debug adapter - we always connect to a running Unreal instance
    await this.launchRequest(response as DebugProtocol.LaunchResponse, args);
  }

  protected disconnectRequest(
    response: DebugProtocol.DisconnectResponse,
    args: DebugProtocol.DisconnectArguments,
  ): void {
    unreal.sendStopDebugging();
    unreal.disconnect();
    this.clearAllDataBreakpoints();

    this.sendResponse(response);
  }

  protected getBreakpointList(path: string): Array<ASBreakpoint> {
    let breakpointList = this.breakpoints.get(path);
    if (!breakpointList) {
      breakpointList = new Array<ASBreakpoint>();
      this.breakpoints.set(path, breakpointList);
    }
    return breakpointList;
  }

  protected setBreakPointsRequest(
    response: DebugProtocol.SetBreakpointsResponse,
    args: DebugProtocol.SetBreakpointsArguments,
  ): void {
    console.error(`[DAP] setBreakPointsRequest called`);
    console.error(`[DAP] args: ${JSON.stringify(args)}`);
    // Handle both args.lines and args.breakpoints (Zed uses breakpoints array)
    const clientLines =
      args.lines || args.breakpoints?.map((bp) => bp.line) || [];
    const clientPath = <string>args.source.path;
    const debugPath = this.convertClientPathToDebugger(clientPath);
    const moduleName = this.GetModuleNameForFilepath(debugPath);
    console.error(`[DAP] Breakpoints for file: ${clientPath}`);
    console.error(`[DAP]   debugPath: ${debugPath}`);
    console.error(`[DAP]   moduleName: ${moduleName}`);
    console.error(`[DAP]   lines: ${clientLines.join(", ")}`);
    console.error(`[DAP]   unreal.connected: ${unreal.connected}`);

    let clientBreakpoints = new Array<DebugProtocol.Breakpoint>();
    let oldBreakpointList = this.getBreakpointList(clientPath);
    let breakpointList = new Array<ASBreakpoint>();

    if (unreal.connected) unreal.clearBreakpoints(debugPath, moduleName);

    for (let line of clientLines) {
      let id = -1;
      for (let oldBP of oldBreakpointList) {
        if (oldBP.line == line) id = oldBP.id;
      }

      if (id == -1) id = this.nextBreakpointId++;

      let clientBreak = <DebugProtocol.Breakpoint>{
        id: id,
        verified: true,
        line: line,
      };
      clientBreakpoints.push(clientBreak);

      let breakpoint = <ASBreakpoint>{ id: clientBreak.id, line: line };
      breakpointList.push(breakpoint);

      if (unreal.connected)
        unreal.setBreakpoint(breakpoint.id, debugPath, line, moduleName);
    }

    this.breakpoints.set(clientPath, breakpointList);

    response.body = {
      breakpoints: clientBreakpoints,
    };
    this.sendResponse(response);
  }

  protected receiveBreakpoint(msg: unreal.Message) {
    let filename = msg.readString();
    let line = msg.readInt();
    let id = msg.readInt();

    let breakpointList = this.getBreakpointList(filename);

    let overlapsExistingBreakpoint = false;
    for (let i = 0; i < breakpointList.length; ++i) {
      let bp = breakpointList[i];
      if (bp.id != id && bp.line == line) {
        overlapsExistingBreakpoint = true;
        break;
      }
    }

    let timeout = 1;

    let adapter = this;
    for (let i = 0; i < breakpointList.length; ++i) {
      let bp = breakpointList[i];
      if (bp.id == id) {
        if (overlapsExistingBreakpoint) {
          breakpointList.splice(i, 1);
          setTimeout(function () {
            adapter.sendEvent(
              new BreakpointEvent("removed", <DebugProtocol.Breakpoint>{
                verified: false,
                id: bp.id,
              }),
            );
          }, timeout++);
        } else if (line == -1) {
          breakpointList.splice(i, 1);
          setTimeout(function () {
            adapter.sendEvent(
              new BreakpointEvent("changed", <DebugProtocol.Breakpoint>{
                verified: false,
                id: bp.id,
                line: bp.line,
              }),
            );
          }, timeout++);
        } else {
          bp.line = line;
          setTimeout(function () {
            adapter.sendEvent(
              new BreakpointEvent("changed", <DebugProtocol.Breakpoint>{
                verified: true,
                id: bp.id,
                line: bp.line,
              }),
            );
          }, timeout++);
        }

        break;
      }
    }

    this.breakpoints.set(filename, breakpointList);
  }

  protected receiveClearDataBreakpoints(msg: unreal.Message) {
    let count = msg.readInt();
    for (let i = 0; i < count; i++) {
      let id = msg.readInt();
      this.clearDataBreakpoint(id);
    }

    if (count == 0) {
      this.clearAllDataBreakpoints();
    }
  }

  protected setExceptionBreakPointsRequest(
    response: DebugProtocol.SetExceptionBreakpointsResponse,
    args: DebugProtocol.SetExceptionBreakpointsArguments,
  ) {
    unreal.sendBreakOptions(args.filters);
    this.sendResponse(response);
  }

  protected threadsRequest(response: DebugProtocol.ThreadsResponse): void {
    response.body = {
      threads: [new Thread(ASDebugSession.THREAD_ID, "Unreal Editor")],
    };
    this.sendResponse(response);
  }

  waitingTraces: Array<DebugProtocol.StackTraceResponse> = [];
  protected stackTraceRequest(
    response: DebugProtocol.StackTraceResponse,
    args: DebugProtocol.StackTraceArguments,
  ): void {
    unreal.sendRequestCallStack();
    this.waitingTraces.push(response);
  }

  protected receiveCallStack(msg: unreal.Message) {
    let stack = new Array<StackFrame>();

    let count = msg.readInt();
    let previousSourcePath: string;
    let previousSourceLine: number;

    for (let i = 0; i < count; ++i) {
      let name = msg.readString().replace(/_Implementation$/, "");
      let sourcePath = msg.readString();
      let line = msg.readInt();

      let moduleName = "";
      if (this.debugServerVersion > 0) {
        moduleName = msg.readString();
      }

      let frame: StackFrame | null = null;
      if (sourcePath && sourcePath.length != 0) {
        if (sourcePath.startsWith("::")) {
          let externalSource: any = new Source(
            sourcePath.substring(2),
            undefined,
            undefined,
            undefined,
            "bp-frame",
          );
          externalSource.presentationHint = "deemphasize";

          frame = new StackFrame(
            i,
            name + " (" + sourcePath.substring(2) + ")",
          );
          frame.presentationHint = "label";
        } else {
          previousSourceLine = line;
          previousSourcePath = sourcePath;

          const absoluteSourcePath =
            this.debugServerVersion > 0
              ? this.resolvePathsToSourcePath(sourcePath, moduleName)
              : sourcePath;
          frame = new StackFrame(
            i,
            name,
            this.createSource(absoluteSourcePath),
            line,
            1,
          );
        }
      } else {
        frame = new StackFrame(i, name);
      }

      if (frame) stack.push(frame);
    }

    if (stack.length == 0) {
      stack.push(new StackFrame(0, "No CallStack"));
    }

    if (this.waitingTraces && this.waitingTraces.length > 0) {
      let response = this.waitingTraces[0];
      this.waitingTraces.splice(0, 1);

      response.body = {
        stackFrames: stack,
        totalFrames: stack.length,
      };

      this.sendResponse(response);
    }
  }

  private resolvePathsToSourcePath(
    sourcePath: string,
    moduleName: string,
  ): string {
    if (fs.existsSync(sourcePath)) {
      return sourcePath;
    }

    let relativeFilename = moduleName.split(".").join(path.sep);
    relativeFilename += ".as";

    for (let root of this._rootPaths) {
      let absoluteFilename = root + path.sep + relativeFilename;
      if (fs.existsSync(absoluteFilename)) {
        return absoluteFilename;
      }
    }

    return sourcePath;
  }

  protected scopesRequest(
    response: DebugProtocol.ScopesResponse,
    args: DebugProtocol.ScopesArguments,
  ): void {
    const frameReference = args.frameId;
    const scopes = new Array<Scope>();

    let variablesScope: any = new Scope(
      "Variables",
      this._variableHandles.create(frameReference + ":%local%"),
      false,
    );
    variablesScope.presentationHint = "locals";
    scopes.push(variablesScope);

    scopes.push(
      new Scope(
        "this",
        this._variableHandles.create(frameReference + ":%this%"),
        false,
      ),
    );
    scopes.push(
      new Scope(
        "Globals",
        this._variableHandles.create(frameReference + ":%module%"),
        false,
      ),
    );

    response.body = {
      scopes: scopes,
    };
    this.sendResponse(response);
  }

  waitingVariableRequests: Array<any> = [];
  protected variablesRequest(
    response: DebugProtocol.VariablesResponse,
    args: DebugProtocol.VariablesArguments,
  ): void {
    if (args.variablesReference === undefined) return;
    const id = this._variableHandles.get(args.variablesReference);
    if (id === undefined) return;
    unreal.sendRequestVariables(id);

    this.waitingVariableRequests.push({
      response: response,
      id: id,
    });
  }

  combineExpression(expr: string, variable: string): string {
    if (variable.startsWith("[") && variable.endsWith("]"))
      return expr + variable;

    return expr + "." + variable;
  }

  protected receiveVariables(msg: unreal.Message) {
    let id = "";
    if (
      this.waitingVariableRequests &&
      this.waitingVariableRequests.length > 0
    ) {
      id = this.waitingVariableRequests[0].id;
    }

    let variables = new Array<DebugProtocol.Variable>();

    let count = msg.readInt();
    for (let i = 0; i < count; ++i) {
      let debugVariable: ASDebugVariable = {
        name: msg.readString(),
        value: msg.readString(),
        type: msg.readString(),
        bHasMembers: msg.readBool(),
        address: BigInt(0),
        valueSize: 0,
      };

      if (this.debugServerVersion >= 2) {
        debugVariable.address = msg.readAddress();
        debugVariable.valueSize = msg.readByte();
      }

      let hint = <DebugProtocol.VariablePresentationHint>{};

      let evalName = this.combineExpression(id, debugVariable.name);

      let varRef = 0;
      if (debugVariable.bHasMembers)
        varRef = this._variableHandles.create(evalName);

      if (debugVariable.name.endsWith("$")) {
        debugVariable.name = debugVariable.name.substr(
          0,
          debugVariable.name.length - 1,
        );
        hint.kind = "method";
      } else if (
        debugVariable.name.startsWith("[") &&
        debugVariable.name.endsWith("]")
      ) {
        hint.kind = "data";
      }

      if (this.dataBreakpoints.has(evalName)) {
        hint.attributes = ["hasDataBreakpoint"];
      }

      let variable = {
        name: debugVariable.name,
        type: debugVariable.type,
        value: debugVariable.value,
        presentationHint: hint,
        variablesReference: varRef,
        evaluateName: debugVariable.name,
      };

      debugVariable.name = evalName.replace(/^[0-9]+:%.*%./g, "");

      this.variableStore.set(
        this.combineExpression(id, variable.evaluateName),
        debugVariable,
      );
      variables.push(variable);
    }

    if (
      this.waitingVariableRequests &&
      this.waitingVariableRequests.length > 0
    ) {
      let response = this.waitingVariableRequests[0].response;
      this.waitingVariableRequests.splice(0, 1);

      response.body = {
        variables: variables,
      };

      this.sendResponse(response);
    }
  }

  protected continueRequest(
    response: DebugProtocol.ContinueResponse,
    args: DebugProtocol.ContinueArguments,
  ): void {
    unreal.sendContinue();
    this.sendResponse(response);
  }

  protected receiveContinued() {
    this.sendEvent(new ContinuedEvent(ASDebugSession.THREAD_ID));
  }

  protected receiveClosed() {
    console.error(`[DAP] receiveClosed - connection to Unreal closed`);
    this.sendEvent(new TerminatedEvent());
  }

  protected pauseRequest(
    response: DebugProtocol.PauseResponse,
    args: DebugProtocol.PauseArguments,
  ): void {
    unreal.sendPause();
    this.sendResponse(response);
  }

  previousException: string | null = null;
  protected receiveStopped(msg: unreal.Message) {
    let Reason = msg.readString();
    let Description = msg.readString();
    let Text = msg.readString();

    if (Text.length != 0 && Reason == "exception") {
      this.previousException = Text;
      this.sendEvent(new StoppedEvent(Reason, ASDebugSession.THREAD_ID, Text));
    } else {
      this.previousException = null;
      this.sendEvent(new StoppedEvent(Reason, ASDebugSession.THREAD_ID));
    }
  }

  protected dataBreakpointInfoRequest(
    response: DebugProtocol.DataBreakpointInfoResponse,
    args: DebugProtocol.DataBreakpointInfoArguments,
    request?: DebugProtocol.Request,
  ): void {
    if (args.variablesReference === undefined) return;
    const id = this._variableHandles.get(args.variablesReference);
    if (id === undefined) return;

    const evalName = this.combineExpression(id, args.name);
    const variable = this.variableStore.get(evalName);

    let dataId = null;
    let description = "Data Breakpoint not available";

    if (
      this.debugServerVersion >= 2 &&
      variable !== undefined &&
      this.dataBreakpoints.get(evalName) === undefined &&
      variable.address !== BigInt(0)
    ) {
      let breakpointSupported = false;
      switch (variable.valueSize) {
        case 1:
        case 2:
        case 4:
        case 8:
          breakpointSupported = true;
          break;
        default:
          breakpointSupported = false;
          break;
      }

      if (breakpointSupported) {
        dataId = evalName;
        description = `Data Breakpoint for ${variable.name} (${variable.valueSize} bytes 0x${variable.address.toString(16).toUpperCase().padStart(16, "0")})`;
      }
    }

    response.body = {
      dataId: dataId,
      description: description,
      accessTypes: ["write"],
      canPersist: false,
    };

    this.sendResponse(response);
  }

  protected setDataBreakpointsRequest(
    response: DebugProtocol.SetDataBreakpointsResponse,
    args: DebugProtocol.SetDataBreakpointsArguments,
    request?: DebugProtocol.Request,
  ): void {
    this.dataBreakpoints.clear();
    let responseBreakpoints = new Array<DebugProtocol.Breakpoint>();

    let dataBreakpoints = new Array<unreal.UnrealDataBreakpoint>();

    const triggerCppDataBreakpoints: boolean = false;
    const hitCount: number = -1;

    for (let i = 0; i < args.breakpoints.length; i++) {
      let newBreakpoint = args.breakpoints[i];
      const variable: ASDebugVariable | undefined = this.variableStore.get(
        newBreakpoint.dataId,
      );
      if (variable === undefined) continue;

      const breakpointId = this.nextBreakpointId++;
      this.dataBreakpoints.set(newBreakpoint.dataId, {
        variable,
        id: breakpointId,
      });

      let responseBreakpoint: DebugProtocol.Breakpoint = {
        id: breakpointId,
        verified: i < ASDebugSession.SUPPORTED_DATA_BREAKPOINT_COUNT,
        instructionReference: `0x${variable.address.toString(16).toUpperCase().padStart(16, "0")})`,
      };
      responseBreakpoints.push(responseBreakpoint);
      dataBreakpoints.push({
        id: breakpointId,
        address: variable.address,
        size: variable.valueSize,
        hitCount: hitCount,
        cppBreakpoint: triggerCppDataBreakpoints,
        name: `${variable.name}, ${variable.valueSize} bytes 0x${variable.address.toString(16).toUpperCase().padStart(16, "0")}`,
      });
    }

    response.body = {
      breakpoints: responseBreakpoints,
    };

    if (unreal.connected) unreal.setDataBreakpoints(dataBreakpoints);

    this.sendResponse(response);
  }

  private clearDataBreakpoint(id: number): void {
    let keyToDelete = undefined;
    for (let [key, value] of this.dataBreakpoints.entries()) {
      if (value.id === id) {
        keyToDelete = key;
        break;
      }
    }

    if (keyToDelete !== undefined) {
      this.dataBreakpoints.delete(keyToDelete);
      this.sendEvent(
        new BreakpointEvent("removed", <DebugProtocol.Breakpoint>{
          verified: false,
          id: id,
        }),
      );
    }
  }

  private clearAllDataBreakpoints(): void {
    this.dataBreakpoints.forEach((bp: ASDataBreakpoint, key: string) => {
      this.sendEvent(
        new BreakpointEvent("removed", <DebugProtocol.Breakpoint>{
          verified: false,
          id: bp.id,
        }),
      );
    });

    this.dataBreakpoints.clear();
  }

  protected exceptionInfoRequest(
    response: DebugProtocol.ExceptionInfoResponse,
    args: DebugProtocol.ExceptionInfoArguments,
  ): void {
    if (!this.previousException) {
      this.sendResponse(response);
      return;
    }

    response.body = {
      exceptionId: "",
      breakMode: "unhandled",
      description: this.previousException,
    };
    this.sendResponse(response);
  }

  protected nextRequest(
    response: DebugProtocol.NextResponse,
    args: DebugProtocol.NextArguments,
  ): void {
    unreal.sendStepOver();
    this.sendResponse(response);
  }

  protected stepInRequest(
    response: DebugProtocol.StepInResponse,
    args: DebugProtocol.StepInArguments,
  ): void {
    unreal.sendStepIn();
    this.sendResponse(response);
  }

  protected stepOutRequest(
    response: DebugProtocol.StepOutResponse,
    args: DebugProtocol.StepOutArguments,
  ): void {
    unreal.sendStepOut();
    this.sendResponse(response);
  }

  protected restartRequest(
    response: DebugProtocol.RestartResponse,
    args: DebugProtocol.RestartArguments,
  ): void {
    this.sendResponse(response);
  }

  waitingEvaluateRequests: Array<any> = [];
  protected evaluateRequest(
    response: DebugProtocol.EvaluateResponse,
    args: DebugProtocol.EvaluateArguments,
  ): void {
    if (args.frameId === undefined) return;
    unreal.sendRequestEvaluate(args.expression, args.frameId);

    this.waitingEvaluateRequests.push({
      expression: args.expression,
      frameId: args.frameId,
      response: response,
    });
  }

  protected receiveEvaluate(msg: unreal.Message) {
    let id = "";
    if (
      this.waitingEvaluateRequests &&
      this.waitingEvaluateRequests.length > 0
    ) {
      id = this.waitingEvaluateRequests[0].expression;
      if (!/^[0-9]+:/.test(id)) {
        id = this.waitingEvaluateRequests[0].frameId + ":" + id;
      }
    }

    let name = msg.readString();
    let value = msg.readString();
    let type = msg.readString();
    let bHasMembers = msg.readBool();

    if (
      this.waitingEvaluateRequests &&
      this.waitingEvaluateRequests.length > 0
    ) {
      let response = this.waitingEvaluateRequests[0].response;
      this.waitingEvaluateRequests.splice(0, 1);

      if (value.length == 0) {
      } else {
        response.body = {
          result: value,
          variablesReference: bHasMembers
            ? this._variableHandles.create(id)
            : 0,
        };
      }
      this.sendResponse(response);
    }
  }

  private createSource(filePath: string): Source {
    return new Source(
      basename(filePath),
      this.convertDebuggerPathToClient(filePath),
      undefined,
      undefined,
      "as-script",
    );
  }

  private gatherRootPaths(): Array<string> {
    const workspaceRoots = process.env.WORKSPACE_ROOTS;
    console.error(`[DAP] WORKSPACE_ROOTS env: ${workspaceRoots}`);
    console.error(`[DAP] process.cwd(): ${process.cwd()}`);
    if (workspaceRoots) {
      const roots = workspaceRoots.split(":");
      console.error(`[DAP] Using workspace roots: ${roots.join(", ")}`);
      return roots;
    }
    console.error(`[DAP] Using cwd as root: ${process.cwd()}`);
    return [process.cwd()];
  }

  private GetModuleNameForFilepath(filePath: string): string {
    // Handle paths that start with ./ (already converted to debug path)
    let pathToConvert = filePath;
    if (filePath.startsWith("./")) {
      pathToConvert = filePath.substring(2); // Remove "./"
    } else {
      // Try to make it relative to a root
      for (let root of this._rootPaths) {
        let relativePath = path.relative(root, filePath);
        if (!relativePath.startsWith("..")) {
          pathToConvert = relativePath;
          break;
        }
      }
    }

    // Convert path to module name: replace separators with dots, remove .as extension
    const moduleName = pathToConvert
      .split(path.sep)
      .join(".")
      .replace(".as", "");
    console.error(
      `[DAP] GetModuleNameForFilepath: ${filePath} -> ${moduleName}`,
    );
    return moduleName;
  }

  private receiveDebugVersion(msg: unreal.Message) {
    this.debugServerVersion = msg.readInt();
  }

  protected convertClientPathToDebugger(clientPath: string): string {
    let bestRoot: string = "";
    for (let root of this._rootPaths) {
      if (clientPath.startsWith(root) && root.length > bestRoot.length)
        bestRoot = root;
    }
    return clientPath.replace(bestRoot, ".");
  }

  protected convertDebuggerPathToClient(debuggerPath: string): string {
    if (debuggerPath.startsWith(".")) {
      for (let root of this._rootPaths) {
        let clientPath = path.join(root, debuggerPath.substring(1));
        if (fs.existsSync(clientPath)) return clientPath;
      }
    }
    return debuggerPath;
  }
}
