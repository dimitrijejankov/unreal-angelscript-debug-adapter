#!/bin/bash

# Installation script for Unreal AngelScript Debug Adapter

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(dirname "$SCRIPT_DIR")"

# Default installation directory
DEFAULT_INSTALL_DIR="$HOME/.angelscript_debug_adapter"

# Parse arguments
LOCAL_INSTALL=false
INSTALL_DIR=""

print_usage() {
    echo "Usage: $0 [OPTIONS] [INSTALL_DIR]"
    echo ""
    echo "Options:"
    echo "  --local    Install from local repository (current directory)"
    echo "  --github   Install from GitHub (default)"
    echo "  -h, --help Show this help message"
    echo ""
    echo "Arguments:"
    echo "  INSTALL_DIR  Installation directory (default: $DEFAULT_INSTALL_DIR)"
    echo ""
    echo "Examples:"
    echo "  $0                    # Install from GitHub to default location"
    echo "  $0 --local            # Install from local repo to default location"
    echo "  $0 --github ~/mydir   # Install from GitHub to ~/mydir"
    echo "  $0 --local ~/mydir    # Copy local repo to ~/mydir and build"
}

while [[ $# -gt 0 ]]; do
    case $1 in
        --local)
            LOCAL_INSTALL=true
            shift
            ;;
        --github)
            LOCAL_INSTALL=false
            shift
            ;;
        -h|--help)
            print_usage
            exit 0
            ;;
        -*)
            echo "Unknown option: $1"
            print_usage
            exit 1
            ;;
        *)
            INSTALL_DIR="$1"
            shift
            ;;
    esac
done

INSTALL_DIR="${INSTALL_DIR:-$DEFAULT_INSTALL_DIR}"

echo "Installing Unreal AngelScript Debug Adapter to $INSTALL_DIR..."

if [ "$LOCAL_INSTALL" = true ]; then
    echo "Installing from local repository at $REPO_DIR..."
    
    if [ "$REPO_DIR" != "$INSTALL_DIR" ]; then
        # Copy local repo to install dir
        mkdir -p "$INSTALL_DIR"
        rsync -av --exclude 'node_modules' --exclude 'out' --exclude '.git' "$REPO_DIR/" "$INSTALL_DIR/"
    fi
    
    cd "$INSTALL_DIR"
else
    # Create installation directory
    mkdir -p "$INSTALL_DIR"

    # Clone the repository if it doesn't exist
    if [ ! -d "$INSTALL_DIR/.git" ]; then
        echo "Cloning repository..."
        git clone https://github.com/dimitrijejankov/unreal-angelscript-debug-adapter.git "$INSTALL_DIR"
    else
        echo "Repository already exists, updating..."
        cd "$INSTALL_DIR"
        git pull
        cd - > /dev/null
    fi
    
    cd "$INSTALL_DIR"
fi

echo "Installing dependencies..."
npm install

echo "Compiling debug adapter..."
npm run compile

# Set up environment variable for Zed
echo "Setting up environment variable for Zed..."
if ! grep -q 'ANGELSCRIPT_DEBUG_ADAPTER_PATH' "$HOME/.zshrc" 2>/dev/null && \
   ! grep -q 'ANGELSCRIPT_DEBUG_ADAPTER_PATH' "$HOME/.bashrc" 2>/dev/null && \
   ! grep -q 'ANGELSCRIPT_DEBUG_ADAPTER_PATH' "$HOME/.bash_profile" 2>/dev/null; then
    
    # Determine which shell configuration file to use
    SHELL_CONFIG=""
    if [ -n "$ZSH_VERSION" ] && [ -f "$HOME/.zshrc" ]; then
        SHELL_CONFIG="$HOME/.zshrc"
    elif [ -f "$HOME/.bashrc" ]; then
        SHELL_CONFIG="$HOME/.bashrc"
    elif [ -f "$HOME/.bash_profile" ]; then
        SHELL_CONFIG="$HOME/.bash_profile"
    fi
    
    if [ -n "$SHELL_CONFIG" ]; then
        echo "" >> "$SHELL_CONFIG"
        echo "# Unreal AngelScript Debug Adapter" >> "$SHELL_CONFIG"
        echo "export ANGELSCRIPT_DEBUG_ADAPTER_PATH=\"$INSTALL_DIR/out/debugAdapter.js\"" >> "$SHELL_CONFIG"
        echo "Added ANGELSCRIPT_DEBUG_ADAPTER_PATH to $SHELL_CONFIG"
    else
        echo ""
        echo "WARNING: Could not determine shell configuration file."
        echo "Please manually add the following line to your shell profile:"
        echo "export ANGELSCRIPT_DEBUG_ADAPTER_PATH=\"$INSTALL_DIR/out/debugAdapter.js\""
    fi
else
    echo "ANGELSCRIPT_DEBUG_ADAPTER_PATH already exists in your shell profile."
fi

# Make sure Node.js is installed
if ! command -v node &> /dev/null; then
    echo ""
    echo "ERROR: Node.js is not installed."
    echo "Please install Node.js before using the debug adapter."
    echo "You can install it from https://nodejs.org/"
    exit 1
fi

echo ""
echo "Installation complete!"
echo ""
echo "To start debugging AngelScript in Zed:"
echo "1. Make sure the AngelScript debug server is enabled in Unreal Engine (Project Settings > Plugins > AngelScript)"
echo "2. Set a breakpoint in your AngelScript code in Zed"
echo "3. Create a debug configuration in your Zed settings"
echo "4. Start the debug session"
echo ""
echo "The debug adapter is installed at: $INSTALL_DIR"
echo "You may need to restart your terminal for the environment variable to take effect."
