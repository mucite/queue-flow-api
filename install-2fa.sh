#!/bin/bash

# TOTP 2FA Installation Script
# This script installs required packages and helps setup environment variables

echo "================================================"
echo "   TOTP 2FA Installation for service-queue"
echo "================================================"
echo ""

# Check if we're in the right directory
if [ ! -f "package.json" ]; then
    echo "❌ Error: package.json not found!"
    echo "Please run this script from the service-queue root directory"
    exit 1
fi

echo "✓ Found package.json"
echo ""

# Install packages
echo "📦 Installing required packages..."
echo "   - speakeasy (TOTP generation)"
echo "   - qrcode (QR code generation)"
echo ""

npm install speakeasy qrcode
npm install --save-dev @types/speakeasy @types/qrcode

if [ $? -eq 0 ]; then
    echo ""
    echo "✅ Packages installed successfully!"
else
    echo ""
    echo "❌ Package installation failed!"
    exit 1
fi

echo ""
echo "================================================"
echo "   Generating Encryption Key"
echo "================================================"
echo ""

# Generate encryption key
ENCRYPTION_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")

echo "🔑 Your encryption key:"
echo ""
echo "ENCRYPTION_KEY=$ENCRYPTION_KEY"
echo ""
echo "⚠️  IMPORTANT: Add this to your .env file NOW!"
echo ""

# Check if .env exists
if [ -f ".env" ]; then
    echo "Found .env file. Would you like to add the key automatically?"
    echo "(This will append the key to your .env file)"
    read -p "Add to .env? (y/n): " -n 1 -r
    echo ""

    if [[ $REPLY =~ ^[Yy]$ ]]; then
        # Check if ENCRYPTION_KEY already exists
        if grep -q "ENCRYPTION_KEY=" .env; then
            echo "⚠️  ENCRYPTION_KEY already exists in .env"
            echo "Please update it manually if you want to change it"
        else
            echo "" >> .env
            echo "# 2FA Encryption Key (32-byte hex string)" >> .env
            echo "ENCRYPTION_KEY=$ENCRYPTION_KEY" >> .env
            echo "✅ Added ENCRYPTION_KEY to .env"
        fi
    else
        echo "Skipped. Please add manually:"
        echo "ENCRYPTION_KEY=$ENCRYPTION_KEY"
    fi
else
    echo "⚠️  No .env file found!"
    echo "Please create .env and add:"
    echo "ENCRYPTION_KEY=$ENCRYPTION_KEY"
fi

echo ""
echo "================================================"
echo "   Installation Complete!"
echo "================================================"
echo ""
echo "Next steps:"
echo "1. ✓ Packages installed"
echo "2. ✓ Encryption key generated"
echo "3. ⏭  Add key to .env (if not done)"
echo "4. ⏭  Restart your server: npm run dev"
echo "5. ⏭  Test at: http://localhost:5173/admin/login"
echo ""
echo "📖 Full documentation: TOTP_2FA_INSTALLATION.md"
echo ""