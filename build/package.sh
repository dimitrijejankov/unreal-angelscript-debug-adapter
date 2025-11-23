#!/bin/bash

# Build script for Unreal AngelScript Debug Adapter

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Function to print colored output
print_status() {
    echo -e "${GREEN}[INFO]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# Get version from package.json
VERSION=$(node -p "require('./package.json').version")
PACKAGE_NAME="unreal-angelscript-debug-adapter-$VERSION"

# Create package directory
print_status "Creating package directory: $PACKAGE_NAME"
rm -rf "dist/$PACKAGE_NAME"
mkdir -p "dist/$PACKAGE_NAME"

# Copy necessary files
print_status "Copying files to package directory..."

# Copy source files
cp -r src "dist/$PACKAGE_NAME/"

# Copy configuration files
cp package.json "dist/$PACKAGE_NAME/"
cp tsconfig.json "dist/$PACKAGE_NAME/"
cp README.md "dist/$PACKAGE_NAME/"
cp LICENSE "dist/$PACKAGE_NAME/"

# Copy schemas directory if it exists
if [ -d "schemas" ]; then
    cp -r schemas "dist/$PACKAGE_NAME/"
fi

# Copy scripts directory if it exists
if [ -d "scripts" ]; then
    cp -r scripts "dist/$PACKAGE_NAME/"
fi

# Create a .gitignore file for the package
print_status "Creating .gitignore for package..."
cat > "dist/$PACKAGE_NAME/.gitignore" << EOF
# Dependencies
node_modules/

# TypeScript compiled output
out/
dist/

# IDE
.vscode/
.idea/

# OS
.DS_Store
Thumbs.db
EOF

# Create installation instructions
print_status "Creating installation instructions..."
cat > "dist/$PACKAGE_NAME/INSTALL.md" << EOF
# Installation Instructions for Unreal AngelScript Debug Adapter v$VERSION

## Prerequisites

- Node.js (version 14 or higher)
- Unreal Engine with AngelScript plugin enabled
- Zed editor with unreal-angelscript-zed extension

## Quick Install

1. Open a terminal and navigate to this directory
2. Run the installation script:
   \`\`\`bash
   bash scripts/install.sh
   \`\`\`

## Manual Install

1. Install dependencies:
   \`\`\`bash
   npm install
   \`\`\`

2. Compile the TypeScript source:
   \`\`\`bash
   npm run compile
   \`\`\`

3. Set the environment variable:
   \`\`\`bash
   # Add to your shell profile (.bashrc, .zshrc, etc.)
   export ANGELSCRIPT_DEBUG_ADAPTER_PATH="\$(pwd)/out/src/debugAdapter.js"
   \`\`\`

4. Restart your terminal or source your shell profile

## Configure Zed

Add the following to your Zed settings (\`~/.config/zed/settings.json\`):

\`\`\`json
{
  "debug_configurations": [
    {
      "name": "Unreal AngelScript: Attach",
      "type": "angelscript",
      "request": "attach",
      "hostname": "127.0.0.1",
      "port": 27099
    }
  ]
}
\`\`\`

## Enable Debug Server in Unreal Engine

1. Open Project Settings > Plugins > AngelScript
2. Check "Enable Debug Server"
3. Note the port number (default is 27099)
4. Restart Unreal Engine

## Start Debugging

1. Open an AngelScript file in Zed
2. Set breakpoints by clicking in the gutter
3. Press \`Ctrl+Shift+D\` to open the debug panel
4. Select "Unreal AngelScript: Attach" configuration
5. Click the "Start Debugging" button
EOF

# Create archive
print_status "Creating archive..."
cd "dist"
tar -czf "$PACKAGE_NAME.tar.gz" "$PACKAGE_NAME"
cd ..

# Create release notes
print_status "Creating release notes..."
cat > "dist/RELEASE_NOTES_$VERSION.md" << EOF
# Unreal AngelScript Debug Adapter v$VERSION

## Features

- Debug AngelScript code in Unreal Engine
- Breakpoint management
- Variable inspection
- Call stack viewing
- Step debugging
- Data breakpoints
- Exception handling

## Compatibility

- Compatible with Zed editor
- Works with Unreal Engine projects using AngelScript
- Requires Node.js 14 or higher

## Changes

This is a standalone version of the debug adapter, adapted from the VSCode extension.

## Installation

See the included \`INSTALL.md\` file for detailed installation instructions.
EOF

print_status "Package created successfully: dist/$PACKAGE_NAME.tar.gz"
print_status "Release notes created: dist/RELEASE_NOTES_$VERSION.md"
