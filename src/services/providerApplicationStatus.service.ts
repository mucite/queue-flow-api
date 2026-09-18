import { Types } from 'mongoose';
import Service from '../models/Service.js';

export type ApplicationKind = 'PENDING' | 'DECLINED';

export interface ProviderApplicationStatus {
    kind: ApplicationKind;
    reason?: string;
    services: {
        id: string;
        name?: string;
        subCity?: string;
        woreda?: string;
        status?: string;
        submittedAt: string;
        decidedAt?: string;
    }[];
}

/**
 * What a provider is allowed to see about their own application while they
 * still cannot sign in: which services they submitted, when, and where each
 * one stands.
 *
 * Submission time comes off the ObjectId, so this needs no schema change.
 *
 * Only ever called after the password has been verified — the services and the
 * decline reason are the provider's own business, not something a phone number
 * alone should reveal.
 */
export const buildProviderApplicationStatus = async (
    userId: string,
    kind: ApplicationKind,
    reason?: string
): Promise<ProviderApplicationStatus> => {
    try {
        const services = await Service.find({ providerUserId: userId, deletedAt: null })
            .select('_id name subCity woreda status decisionNotify')
            .sort({ _id: -1 })
            .limit(10)
            .lean();

        return {
            kind,
            ...(reason ? { reason } : {}),
            services: services.map((service: any) => ({
                id: String(service._id),
                name: service.name,
                subCity: service.subCity,
                woreda: service.woreda,
                status: service.status,
                submittedAt: new Types.ObjectId(String(service._id)).getTimestamp().toISOString(),
                decidedAt: service.decisionNotify?.decidedAt
                    ? new Date(service.decisionNotify.decidedAt).toISOString()
                    : undefined
            }))
        };
    } catch (error: any) {
        // The refusal itself matters more than the detail behind it.
        console.error('[buildProviderApplicationStatus] Error:', error.message);
        return { kind, ...(reason ? { reason } : {}), services: [] };
    }
};
