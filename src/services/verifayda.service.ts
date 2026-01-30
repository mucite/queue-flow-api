import axios from 'axios';
import { SignJWT, importJWK } from 'jose';
import {
    VERIFAYDA_CLIENT_ID,
    VERIFAYDA_TOKEN_ENDPOINT,
    VERIFAYDA_USERINFO_ENDPOINT,
    VERIFAYDA_REDIRECT_URI,
    VERIFAYDA_PRIVATE_KEY_BASE64,
    VERIFAYDA_CLIENT_ASSERTION_TYPE
} from '../config/env.js';

/**
 * VeriFayda/eSignet OIDC Integration Service
 * Implements OIDC authentication flow for FIN verification
 */

interface TokenResponse {
    access_token: string;
    token_type: string;
    expires_in: number;
    id_token?: string;
}

interface UserInfoResponse {
    sub: string; // FIN number
    name: string;
    email?: string;
    phone_number?: string;
    gender?: string;
    birthdate?: string;
    picture?: string;
    address?: {
        zone?: string;
        woreda?: string;
        region?: string;
        formatted?: string;
    };
    nationality?: string;
}

/**
 * Generate signed JWT for client assertion
 * Required by VeriFayda for secure client authentication
 */
export const generateClientAssertion = async (): Promise<string> => {
    try {
        // Decode the base64-encoded JWK private key
        const jwkJson = Buffer.from(VERIFAYDA_PRIVATE_KEY_BASE64, 'base64').toString('utf-8');
        const jwk = JSON.parse(jwkJson);

        // Import the JWK as a private key
        const privateKey = await importJWK(jwk, 'RS256');

        // Create JWT payload
        const payload = {
            iss: VERIFAYDA_CLIENT_ID, // Issuer (client_id)
            sub: VERIFAYDA_CLIENT_ID, // Subject (client_id)
            aud: VERIFAYDA_TOKEN_ENDPOINT // Audience (token endpoint)
        };

        // Sign the JWT
        const jwt = await new SignJWT(payload)
            .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
            .setIssuedAt()
            .setExpirationTime('2h')
            .sign(privateKey);

        return jwt;
    } catch (error: any) {
        console.error('[VeriFayda] Failed to generate client assertion:', error.message);
        throw new Error('Failed to generate client assertion');
    }
};

/**
 * Exchange authorization code for access token
 * @param code - Authorization code from VeriFayda callback
 * @param codeVerifier - PKCE code verifier (must match code_challenge)
 */
export const exchangeCodeForToken = async (
    code: string,
    codeVerifier: string
): Promise<TokenResponse> => {
    try {
        // Generate signed JWT for client assertion
        const clientAssertion = await generateClientAssertion();

        // Build form-encoded request body
        const params = new URLSearchParams({
            grant_type: 'authorization_code',
            code: code,
            redirect_uri: VERIFAYDA_REDIRECT_URI,
            client_id: VERIFAYDA_CLIENT_ID,
            client_assertion_type: VERIFAYDA_CLIENT_ASSERTION_TYPE,
            client_assertion: clientAssertion,
            code_verifier: codeVerifier
        });

        console.log('[VeriFayda] Exchanging code for token...');

        const response = await axios.post<TokenResponse>(
            VERIFAYDA_TOKEN_ENDPOINT,
            params.toString(),
            {
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded'
                }
            }
        );

        console.log('[VeriFayda] Token exchange successful');
        return response.data;
    } catch (error: any) {
        console.error('[VeriFayda] Token exchange failed:', error.response?.data || error.message);
        throw new Error(error.response?.data?.error_description || 'Token exchange failed');
    }
};

/**
 * Fetch user information using access token
 * @param accessToken - Access token from token exchange
 */
export const fetchUserInfo = async (accessToken: string): Promise<UserInfoResponse> => {
    try {
        console.log('[VeriFayda] Fetching user info...');

        const response = await axios.get<string>(
            VERIFAYDA_USERINFO_ENDPOINT,
            {
                headers: {
                    Authorization: `Bearer ${accessToken}`
                }
            }
        );

        // VeriFayda returns userinfo as a JWT - decode it
        const userInfoJwt = response.data;

        // Import jose for JWT decoding
        const jose = await import('jose');
        const decoded = jose.decodeJwt(userInfoJwt) as UserInfoResponse;

        console.log('[VeriFayda] User info fetched successfully');
        return decoded;
    } catch (error: any) {
        console.error('[VeriFayda] User info fetch failed:', error.response?.data || error.message);
        throw new Error('Failed to fetch user information');
    }
};

/**
 * Generate PKCE code challenge from code verifier
 * @param codeVerifier - Random string (43-128 characters)
 */
export const generateCodeChallenge = async (codeVerifier: string): Promise<string> => {
    const encoder = new TextEncoder();
    const data = encoder.encode(codeVerifier);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const base64String = Buffer.from(hashArray).toString('base64');

    // Convert to base64url
    return base64String
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=/g, '');
};

/**
 * Generate random code verifier for PKCE
 * @returns Random string (43-128 characters, alphanumeric + -._~)
 */
export const generateCodeVerifier = (): string => {
    const array = new Uint8Array(32);
    crypto.getRandomValues(array);
    return Buffer.from(array)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=/g, '');
};

export default {
    generateClientAssertion,
    exchangeCodeForToken,
    fetchUserInfo,
    generateCodeChallenge,
    generateCodeVerifier
};