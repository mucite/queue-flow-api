import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';

interface AuthRequest extends Request {
    user?: any;
}

const getCookieToken = (cookieHeader?: string) => {
    if (!cookieHeader) return undefined;
    const parts = cookieHeader.split(';').map(part => part.trim());
    for (const part of parts) {
        if (part.startsWith('qf_token=')) {
            return decodeURIComponent(part.slice('qf_token='.length));
        }
    }
    return undefined;
};

export default (req: AuthRequest, res: Response, next: NextFunction) => {
    const headerToken = req.headers.authorization?.split(' ')[1];
    const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined;
    const cookieToken = getCookieToken(req.headers.cookie);
    const token = cookieToken || headerToken || queryToken;
    if (!token) return res.status(401).json({ message: 'Unauthorized' });

    try {
        req.user = jwt.verify(token, process.env.JWT_SECRET!);
        next();
    } catch (err) {
        return res.status(401).json({ message: 'Invalid token' });
    }
};
