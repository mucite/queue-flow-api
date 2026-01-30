import mongoose from 'mongoose';
import dotenv from 'dotenv';
import AuditLog from '../src/models/AuditLog';
import SecurityEvent from '../src/models/SecurityEvent';
import { LOW_PRIORITY_AUDITS } from '../src/config/audit.config';

dotenv.config();

/**
 * Cleanup old audit logs
 */
async function cleanupAudits() {
    try {
        const args = process.argv.slice(2);
        const daysArg = args.find(arg => arg.startsWith('--days='));
        const typeArg = args.find(arg => arg.startsWith('--type='));
        const lowPriorityOnly = args.includes('--low-priority');
        const dryRun = args.includes('--dry-run');

        const days = daysArg ? parseInt(daysArg.split('=')[1]) : 90;
        const type = typeArg ? typeArg.split('=')[1] : 'all';

        await mongoose.connect(process.env.MONGO_URI!);
        console.log('Connected to MongoDB\n');

        const cutoffDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

        console.log('='.repeat(60));
        console.log('AUDIT CLEANUP');
        console.log('='.repeat(60));
        console.log(`Mode: ${dryRun ? 'DRY RUN (no changes)' : 'LIVE (will delete)'}`);
        console.log(`Cutoff Date: ${cutoffDate.toISOString()}`);
        console.log(`Days: ${days}`);
        console.log(`Type: ${type}`);
        console.log(`Low Priority Only: ${lowPriorityOnly}`);
        console.log('='.repeat(60) + '\n');

        let deletedAudits = 0;
        let deletedSecurity = 0;

        // Cleanup audit logs
        if (type === 'all' || type === 'audit') {
            let query: any = { createdAt: { $lt: cutoffDate } };

            if (lowPriorityOnly) {
                query.action = { $in: LOW_PRIORITY_AUDITS };
            }

            const auditCount = await AuditLog.countDocuments(query);
            console.log(`📊 Audit logs to delete: ${auditCount.toLocaleString()}`);

            if (!dryRun && auditCount > 0) {
                const result = await AuditLog.deleteMany(query);
                deletedAudits = result.deletedCount || 0;
                console.log(`✅ Deleted ${deletedAudits.toLocaleString()} audit logs\n`);
            }
        }

        // Cleanup security events
        if (type === 'all' || type === 'security') {
            const securityQuery = { createdAt: { $lt: cutoffDate } };
            const securityCount = await SecurityEvent.countDocuments(securityQuery);
            console.log(`📊 Security events to delete: ${securityCount.toLocaleString()}`);

            if (!dryRun && securityCount > 0) {
                const result = await SecurityEvent.deleteMany(securityQuery);
                deletedSecurity = result.deletedCount || 0;
                console.log(`✅ Deleted ${deletedSecurity.toLocaleString()} security events\n`);
            }
        }

        if (dryRun) {
            console.log('\n🔍 This was a dry run. No changes were made.');
            console.log('Run without --dry-run to actually delete the logs.\n');
        } else {
            console.log('\n✅ Cleanup complete!');
            console.log(`Total deleted: ${(deletedAudits + deletedSecurity).toLocaleString()} documents\n`);
        }

        await mongoose.disconnect();
    } catch (error) {
        console.error('Error cleaning up audits:', error);
        process.exit(1);
    }
}

// Show usage if --help
if (process.argv.includes('--help')) {
    console.log(`
Usage: npm run cleanup:audits [options]

Options:
  --days=<number>      Delete logs older than N days (default: 90)
  --type=<type>        Type to clean: all, audit, security (default: all)
  --low-priority       Delete only low-priority audit actions
  --dry-run            Show what would be deleted without deleting
  --help               Show this help

Examples:
  npm run cleanup:audits -- --days=90
  npm run cleanup:audits -- --days=30 --low-priority
  npm run cleanup:audits -- --type=security --days=180
  npm run cleanup:audits -- --dry-run
    `);
    process.exit(0);
}

cleanupAudits();