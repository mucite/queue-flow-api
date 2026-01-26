import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import User from '../models/User';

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

export default async (req: AuthRequest, res: Response, next: NextFunction) => {
    const headerToken = req.headers.authorization?.split(' ')[1];
    const cookieToken = getCookieToken(req.headers.cookie);
    const token = cookieToken || headerToken;
    if (!token) return res.status(401).json({ message: 'Unauthorized' });

    try {
        req.user = jwt.verify(token, process.env.JWT_SECRET!);
        const user = await User.findById(req.user.id).select('isActive deletedAt role');
        if (!user || user.deletedAt) {
            return res.status(401).json({ message: 'Unauthorized' });
        }
        if (user.isActive === false) {
            return res.status(403).json({ message: 'Account deactivated. Contact support.' });
        }
        req.user.role = user.role;
        next();
    } catch(err) {
        return res.status(401).json({ message: 'Invalid token' });
    }
};
