/**
 * Generate RS256 JWK Keypair for VeriFayda Client Assertion
 *
 * This script generates a public/private RS256 JWK keypair for authenticating
 * with VeriFayda/eSignet OIDC token endpoint.
 *
 * Usage:
 *   node scripts/generate-verifayda-keypair.js
 *
 * Output:
 *   - Private JWK (base64 encoded) - Add to VERIFAYDA_PRIVATE_KEY_BASE64 in .env
 *   - Public JWK (JSON) - Share with National ID Program Ethiopia for RP registration
 */

import { generateKeyPair, exportJWK } from 'jose';

async function generateVeriFaydaKeypair() {
    console.log('🔐 Generating RS256 JWK Keypair for VeriFayda...\n');

    try {
        // Generate RSA keypair for RS256 algorithm
        const { privateKey, publicKey } = await generateKeyPair('RS256', {
            modulusLength: 2048
        });

        // Export as JWK format
        const privateJWK = await exportJWK(privateKey);
        const publicJWK = await exportJWK(publicKey);

        // Add key ID (kid) for key rotation support
        const kid = `verifayda-key-${Date.now()}`;
        privateJWK.kid = kid;
        publicJWK.kid = kid;

        // Base64 encode the private JWK for .env storage
        const privateJWKString = JSON.stringify(privateJWK);
        const privateKeyBase64 = Buffer.from(privateJWKString).toString('base64');

        console.log('✅ Keypair Generated Successfully!\n');
        console.log('━'.repeat(80));
        console.log('\n📝 STEP 1: Add this to your service-queue/.env file:\n');
        console.log('VERIFAYDA_PRIVATE_KEY_BASE64=' + privateKeyBase64);
        console.log('\n' + '━'.repeat(80));
        console.log('\n📤 STEP 2: Share this PUBLIC JWK with National ID Program Ethiopia:\n');
        console.log(JSON.stringify(publicJWK, null, 2));
        console.log('\n' + '━'.repeat(80));
        console.log('\n⚠️  SECURITY WARNINGS:');
        console.log('   • NEVER share the private key (base64 string above)');
        console.log('   • ONLY share the public JWK (JSON above) with VeriFayda');
        console.log('   • Store the private key securely in .env (add to .gitignore)');
        console.log('   • Rotate keys periodically for security');
        console.log('\n📖 For full setup instructions, see: docs/FIN_VERIFICATION_SETUP.md\n');

    } catch (error) {
        console.error('❌ Error generating keypair:', error.message);
        process.exit(1);
    }
}

// Run the generator
generateVeriFaydaKeypair();