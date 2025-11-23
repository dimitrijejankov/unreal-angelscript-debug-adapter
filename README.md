# Unreal AngelScript Debug Adapter

A standalone Debug Adapter Protocol (DAP) server for debugging Unreal Engine AngelScript code.

## Overview

This debug adapter allows you to debug AngelScript code running in Unreal Engine through any editor or IDE that supports the Debug Adapter Protocol, including VS Code and Zed editor.

## Features

- Breakpoint management (set, clear, enable/disable breakpoints)
- Stepping through code (step over, step into, step out)
- Variable inspection
- Call stack viewing
- Data breakpoints (memory watchpoints)
- Exception handling

## Installation

### Quick Install

Run the install script to install the debug adapter to `~/.angelscript_debug_adapter/`:

```bash
# Install from GitHub
./scripts/install.sh

# Or install from local repository
./scripts/install.sh --local
```

### Manual Installation

1. Clone this repository
2. Install dependencies:
   ```bash
   npm install
   ```
3. Compile the TypeScript source:
   ```bash
   npm run compile
   ```

## Usage

### Unreal Engine Setup

1. Enable the AngelScript debug server in your Unreal Engine project
   - In Project Settings > Plugins > AngelScript, enable "Enable Debug Server"
   - Note the port number (default is 27099)

2. Start your project with the AngelScript plugin active

### Editor Configuration

#### Zed Editor

1. Install the [unreal-angelscript-zed](https://github.com/dimitrijejankov/zed-unreal-angelscript) extension
2. Run the install script to install the debug adapter:
   ```bash
   ./scripts/install.sh --local
   ```
3. Create a debug configuration in `.zed/debug.json` in your project:
   ```json
   [
     {
       "label": "Attach to Unreal Angelscript",
       "adapter": "angelscript",
       "request": "attach"
     }
   ]
   ```
4. Set breakpoints in your `.as` files
5. Start the debug session from Zed's debug panel

#### VS Code

1. Install the unreal-angelscript extension
2. Create a launch configuration in `.vscode/launch.json`:
   ```json
   {
     "version": "0.2.0",
     "configurations": [
       {
         "name": "AngelScript: Attach",
         "type": "angelscript",
         "request": "attach",
         "hostname": "127.0.0.1",
         "port": 27099
       }
     ]
   }
   ```

## Configuration Options

- `hostname`: The hostname or IP address of the Unreal Engine debug server (default: "127.0.0.1")
- `port`: The port of the Unreal Engine debug server (default: 27099)
- `debugAdapterPath`: Path to the debug adapter JS file (default: `~/.angelscript_debug_adapter/out/debugAdapter.js`)
- `trace`: Enable verbose logging (default: false)

## Development

To modify the debug adapter:

1. Make changes to the TypeScript source files in `src/`
2. Compile with `npm run compile`
3. Test with your editor of choice

## Architecture

The debug adapter consists of three main components:

- `debugAdapter.ts`: Entry point that starts the debug session
- `debug.ts`: Implements DAP via vscode-debugadapter library, handling communication with the editor
- `unreal-debugclient.ts`: Low-level TCP communication with Unreal Engine using a custom binary protocol

## License

MIT