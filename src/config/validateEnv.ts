/**
 * Environment Variable Validation
 *
 * Validates that all required environment variables are set and meet security standards.
 * Runs on server startup to catch configuration errors early.
 */

interface ValidationResult {
    valid: boolean;
    errors: string[];
    warnings: string[];
}

export function validateEnv(): ValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];

    // Required environment variables
    const required = [
        'JWT_SECRET',
        'MONGO_URI',
        'CORS_ORIGIN',
        'FRONTEND_URL',
    ];

    // Check required variables exist
    const missing = required.filter(key => !process.env[key]);
    if (missing.length > 0) {
        errors.push(`Missing required environment variables: ${missing.join(', ')}`);
    }

    // Validate JWT_SECRET strength
    if (process.env.JWT_SECRET) {
        const jwtSecret = process.env.JWT_SECRET;

        if (jwtSecret.length < 32) {
            warnings.push('JWT_SECRET should be at least 32 characters for strong security');
        }

        if (jwtSecret === 'replace-with-strong-secret-in-production') {
            errors.push('JWT_SECRET must be changed from the default value!');
        }

        // Check for common weak secrets
        const weakSecrets = ['secret', 'password', '12345678', 'changeme'];
        if (weakSecrets.some(weak => jwtSecret.toLowerCase().includes(weak))) {
            errors.push('JWT_SECRET appears to be weak. Use a strong random string.');
        }
    }

    // Validate CRON_SECRET if present
    if (process.env.CRON_SECRET === 'replace-with-strong-secret-for-cron-jobs') {
        warnings.push('CRON_SECRET should be changed from the default value');
    }

    // Production-specific validations
    if (process.env.NODE_ENV === 'production') {
        // Check CORS origin is not localhost
        if (process.env.CORS_ORIGIN && process.env.CORS_ORIGIN.includes('localhost')) {
            warnings.push('CORS_ORIGIN should be set to production domain, not localhost');
        }

        // Check MongoDB URI is not localhost
        if (process.env.MONGO_URI && process.env.MONGO_URI.includes('localhost')) {
            warnings.push('MONGO_URI should point to production database, not localhost');
        }

        // Check HTTPS in production URLs
        if (process.env.FRONTEND_URL && !process.env.FRONTEND_URL.startsWith('https://')) {
            warnings.push('FRONTEND_URL should use HTTPS in production');
        }

        // Check payment gateway keys are set
        if (!process.env.CHAPA_SECRET_KEY || process.env.CHAPA_SECRET_KEY === 'your-chapa-secret-key') {
            errors.push('CHAPA_SECRET_KEY must be set in production');
        }
    }

    // Validate MongoDB URI format
    if (process.env.MONGO_URI) {
        const mongoUri = process.env.MONGO_URI;
        if (!mongoUri.startsWith('mongodb://') && !mongoUri.startsWith('mongodb+srv://')) {
            errors.push('MONGO_URI must start with mongodb:// or mongodb+srv://');
        }
    }

    // Validate numeric environment variables
    const numericVars = [
        { key: 'PORT', min: 1, max: 65535 },
        { key: 'MONGO_POOL_SIZE', min: 10, max: 1000 },
        { key: 'MONGO_MIN_POOL_SIZE', min: 1, max: 100 },
        { key: 'DEFAULT_BOOKING_FEE', min: 0, max: 10000 },
    ];

    for (const { key, min, max } of numericVars) {
        const value = process.env[key];
        if (value) {
            const num = parseInt(value, 10);
            if (isNaN(num)) {
                errors.push(`${key} must be a valid number`);
            } else if (num < min || num > max) {
                warnings.push(`${key} should be between ${min} and ${max} (current: ${num})`);
            }
        }
    }

    // Validate boolean environment variables
    const booleanVars = ['MAINTENANCE_MODE', 'SMS_ENABLED', 'LOAD_TEST_MODE'];
    for (const key of booleanVars) {
        const value = process.env[key];
        if (value && !['true', 'false'].includes(value.toLowerCase())) {
            warnings.push(`${key} should be 'true' or 'false' (current: ${value})`);
        }
    }

    // Check for suspicious localhost in production
    if (process.env.NODE_ENV === 'production') {
        const urlVars = ['CORS_ORIGIN', 'FRONTEND_URL', 'CHAPA_CALLBACK_URL', 'CHAPA_RETURN_URL'];
        for (const key of urlVars) {
            const value = process.env[key];
            if (value && (value.includes('localhost') || value.includes('127.0.0.1'))) {
                errors.push(`${key} contains localhost in production environment`);
            }
        }
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
    };
}

/**
 * Logs validation results and exits if critical errors found
 */
export function validateAndLogEnv(): void {
    const result = validateEnv();

    if (result.errors.length > 0) {
        console.error('\n❌ Environment Validation FAILED:\n');
        result.errors.forEach(error => console.error(`  - ${error}`));
        console.error('\nServer cannot start with invalid configuration.\n');
        process.exit(1);
    }

    if (result.warnings.length > 0) {
        console.warn('\n⚠️  Environment Validation Warnings:\n');
        result.warnings.forEach(warning => console.warn(`  - ${warning}`));
        console.warn('');
    }

    if (result.errors.length === 0 && result.warnings.length === 0) {
        console.log('✅ Environment variables validated');
    }
}
