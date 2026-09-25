import { body, param, query, validationResult, ValidationChain } from 'express-validator';
import { Request, Response, NextFunction } from 'express';

/**
 * Middleware to validate request inputs using express-validator
 * Prevents injection attacks, data corruption, and API abuse
 */
export const validate = (validations: ValidationChain[]) => {
    return async (req: Request, res: Response, next: NextFunction) => {
        // Run all validations
        await Promise.all(validations.map(validation => validation.run(req)));

        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                error: 'Validation failed',
                details: errors.array().map(err => ({
                    field: err.type === 'field' ? err.path : undefined,
                    message: err.msg
                }))
            });
        }
        next();
    };
};

/**
 * Common validation rules
 */
export const validators = {
    // MongoDB ObjectId validation
    mongoId: (field: string) =>
        param(field).isMongoId().withMessage(`Invalid ${field}`),

    // Ethiopian phone number (09xxxxxxxx or 07xxxxxxxx)
    ethiopianPhone: body('phone')
        .matches(/^0[79]\d{8}$/)
        .withMessage('Invalid Ethiopian phone number. Format: 09xxxxxxxx or 07xxxxxxxx'),

    // Email validation with normalization
    email: body('email')
        .isEmail()
        .normalizeEmail()
        .withMessage('Invalid email address'),

    // ISO 8601 date validation — do NOT coerce to Date; String-typed Mongoose
    // fields would then fall back to Date.prototype.toString() on save.
    isoDate: (field: string) =>
        body(field)
            .isISO8601()
            .withMessage(`${field} must be a valid ISO 8601 date`),

    // Positive integer
    positiveInt: (field: string) =>
        body(field)
            .isInt({ min: 1 })
            .withMessage(`${field} must be a positive integer`),

    // Non-negative integer
    nonNegativeInt: (field: string) =>
        body(field)
            .isInt({ min: 0 })
            .withMessage(`${field} must be a non-negative integer`),

    // String with length constraints
    string: (field: string, min: number, max: number) =>
        body(field)
            .trim()
            .isLength({ min, max })
            .withMessage(`${field} must be between ${min} and ${max} characters`),

    // Optional string field
    optionalString: (field: string, max: number = 500) =>
        body(field)
            .optional()
            .trim()
            .isLength({ max })
            .withMessage(`${field} must not exceed ${max} characters`),

    // Enum validation
    enum: (field: string, values: string[]) =>
        body(field)
            .isIn(values)
            .withMessage(`${field} must be one of: ${values.join(', ')}`),

    // Boolean validation
    boolean: (field: string) =>
        body(field)
            .isBoolean()
            .withMessage(`${field} must be a boolean`),

    // Amount/Price validation (positive number with 2 decimal places)
    amount: (field: string) =>
        body(field)
            .isFloat({ min: 0 })
            .withMessage(`${field} must be a positive number`)
            .custom(value => {
                // Check max 2 decimal places
                const decimal = String(value).split('.')[1];
                if (decimal && decimal.length > 2) {
                    throw new Error(`${field} must have maximum 2 decimal places`);
                }
                return true;
            }),

    // URL validation
    url: (field: string) =>
        body(field)
            .isURL({ protocols: ['http', 'https'], require_protocol: true })
            .withMessage(`${field} must be a valid URL`),

    // Query parameter pagination
    pagination: [
        query('page')
            .optional()
            .isInt({ min: 1 })
            .withMessage('page must be a positive integer'),
        query('limit')
            .optional()
            .isInt({ min: 1, max: 100 })
            .withMessage('limit must be between 1 and 100'),
    ],
};

/**
 * Business user-specific validations (staff, admin, provider)
 * Stricter password requirements: minimum 6 characters with at least one letter and one number
 */
export const businessUserValidators = {
    register: [
        validators.string('firstName', 2, 50),
        validators.string('fatherName', 2, 50),
        validators.ethiopianPhone,
        body('password')
            .isLength({ min: 6 })
            .withMessage('Password must be at least 6 characters')
            .matches(/^(?=.*[a-zA-Z])(?=.*\d)/)
            .withMessage('Password must contain at least one letter and one number'),
    ],

    login: [
        validators.ethiopianPhone,
        body('password').notEmpty().withMessage('Password is required'),
    ],
};