import Redis, { RedisOptions, ClusterOptions } from 'ioredis';

type RedisMode = 'single' | 'sentinel' | 'cluster';

let redisClient: Redis | any | null = null;
let isConnecting = false;

/**
 * Determine Redis mode from environment variables
 */
function getRedisMode(): RedisMode {
  if (process.env.REDIS_CLUSTER_NODES) return 'cluster';
  if (process.env.REDIS_SENTINELS) return 'sentinel';
  return 'single';
}

/**
 * Parse comma-separated nodes string into array of {host, port}
 * Example: "host1:6379,host2:6379" -> [{host: "host1", port: 6379}, ...]
 */
function parseNodes(nodesString: string): Array<{ host: string; port: number }> {
  return nodesString.split(',').map(node => {
    const [host, port] = node.trim().split(':');
    return { host, port: parseInt(port) || 6379 };
  });
}

/**
 * Get or create Redis client singleton
 * Supports three modes: single, sentinel, cluster
 */
export function getRedisClient(): any {
  if (redisClient) {
    return redisClient;
  }

  // Running without Redis (one instance, nothing worth paying a cache for):
  // a stand-in that is never 'ready', so every caller takes the fallback it
  // already has (in-memory rate limits, uncached reads), and that never opens
  // a connection, so nothing retries against a server that isn't there.
  if (process.env.REDIS_DISABLED === 'true') {
    const disabled = () => Promise.reject(new Error('Redis disabled (REDIS_DISABLED=true)'));
    redisClient = new Proxy({ status: 'end' }, {
      get: (target: any, prop) => {
        if (prop in target) return target[prop];
        if (prop === 'then') return undefined; // not a promise
        if (prop === 'on' || prop === 'once' || prop === 'off' || prop === 'removeListener') return () => redisClient;
        if (prop === 'quit' || prop === 'disconnect') return () => Promise.resolve();
        return disabled;
      },
    });
    console.log('[Redis] Disabled (REDIS_DISABLED=true) — using in-memory fallbacks');
    return redisClient;
  }

  const mode = getRedisMode();

  switch (mode) {
    case 'cluster': {
      // Redis Cluster mode - for high availability and sharding
      const nodes = parseNodes(process.env.REDIS_CLUSTER_NODES!);
      const options: ClusterOptions = {
        redisOptions: {
          password: process.env.REDIS_PASSWORD,
          maxRetriesPerRequest: 3,
          connectTimeout: 10000,
          commandTimeout: 5000
        },
        clusterRetryStrategy: (times) => Math.min(times * 50, 2000),
        enableOfflineQueue: true,
        lazyConnect: true
      };

      redisClient = new Redis.Cluster(nodes, options);
      console.log(`[Redis] Cluster mode initialized with ${nodes.length} nodes`);
      break;
    }

    case 'sentinel': {
      // Redis Sentinel mode - for automatic failover
      const sentinels = parseNodes(process.env.REDIS_SENTINELS!);
      const options: RedisOptions = {
        sentinels,
        name: process.env.REDIS_MASTER_NAME || 'mymaster',
        password: process.env.REDIS_PASSWORD,
        sentinelPassword: process.env.REDIS_SENTINEL_PASSWORD,
        db: parseInt(process.env.REDIS_DB || '0'),
        maxRetriesPerRequest: 3,
        connectTimeout: 10000,
        commandTimeout: 5000,
        retryStrategy: (times) => Math.min(times * 50, 2000),
        reconnectOnError: (err) => {
          const targetError = 'READONLY';
          return err.message.includes(targetError);
        },
        enableOfflineQueue: true,
        lazyConnect: true
      };

      redisClient = new Redis(options);
      console.log(`[Redis] Sentinel mode initialized with ${sentinels.length} sentinels`);
      break;
    }

    case 'single':
    default: {
      // Single Redis instance - for development and small deployments
      const options: RedisOptions = {
        host: process.env.REDIS_HOST || 'localhost',
        port: parseInt(process.env.REDIS_PORT || '6379'),
        password: process.env.REDIS_PASSWORD,
        db: parseInt(process.env.REDIS_DB || '0'),
        maxRetriesPerRequest: 3,
        enableOfflineQueue: true,
        connectTimeout: 10000,
        commandTimeout: 5000,
        retryStrategy: (times) => Math.min(times * 50, 2000),
        reconnectOnError: (err) => {
          const targetError = 'READONLY';
          return err.message.includes(targetError);
        },
        lazyConnect: true
      };

      // A managed Redis/Valkey hands out one connection string, with TLS
      // (rediss://) and a password in it; ioredis reads all of that from the
      // URL. Host and port stay the way to reach a local one.
      // Explicit host/port/password would override what the URL says
      const { host: _host, port: _port, password: _password, ...connection } = options;
      redisClient = process.env.REDIS_URL
        ? new Redis(process.env.REDIS_URL, connection)
        : new Redis(options);
      console.log(`[Redis] Single node mode initialized${process.env.REDIS_URL ? ' (REDIS_URL)' : ''}`);
      break;
    }
  }

  // Event handlers work for all modes
  redisClient.on('error', (err: any) => {
    console.error('[Redis] Error:', err.message);
  });

  redisClient.on('connect', () => {
    console.log('[Redis] Connected successfully');
    isConnecting = false;
  });

  redisClient.on('ready', () => {
    console.log('[Redis] Ready to accept commands');
  });

  redisClient.on('close', () => {
    console.log('[Redis] Connection closed');
  });

  redisClient.on('reconnecting', () => {
    console.log('[Redis] Reconnecting...');
    isConnecting = true;
  });

  redisClient.on('end', () => {
    console.log('[Redis] Connection ended');
  });

  // Cluster-specific events
  if (redisClient.constructor.name === 'Cluster') {
    redisClient.on('node error', (err: any, address: string) => {
      console.error(`[Redis] Node error at ${address}:`, err.message);
    });

    redisClient.on('+node', (node: any) => {
      console.log('[Redis] Node added to cluster:', node.options?.host);
    });

    redisClient.on('-node', (node: any) => {
      console.log('[Redis] Node removed from cluster:', node.options?.host);
    });
  }

  return redisClient;
}

/**
 * Initialize Redis connection
 */
export async function initRedis(): Promise<boolean> {
  try {
    const client = getRedisClient();
    await client.connect();

    // Test the connection
    await client.ping();
    console.log('[Redis] Connection initialized and tested successfully');
    return true;
  } catch (error) {
    console.error('[Redis] Failed to initialize:', error);
    return false;
  }
}

/**
 * Close Redis connection gracefully
 */
export async function closeRedis(): Promise<void> {
  if (!redisClient) {
    return;
  }

  // Store reference to avoid race conditions
  const client = redisClient;
  redisClient = null;
  isConnecting = false;

  try {
    // Check if connection is still active before attempting quit
    if (client.status === 'ready' || client.status === 'connect') {
      await client.quit();
      console.log('[Redis] Connection closed gracefully');
    } else {
      console.log(`[Redis] Connection already in state: ${client.status}, skipping quit`);
    }
  } catch (error) {
    console.error('[Redis] Error closing connection:', error);
    // Force disconnect if quit fails and client still exists
    try {
      if (client && typeof client.disconnect === 'function') {
        client.disconnect();
      }
    } catch (disconnectError) {
      console.error('[Redis] Error during force disconnect:', disconnectError);
    }
  }
}

/**
 * Check if Redis is available and ready
 */
export function isRedisAvailable(): boolean {
  if (!redisClient) return false;
  return redisClient.status === 'ready';
}

/**
 * Health check for Redis
 */
export async function checkRedisHealth(): Promise<{
  status: 'healthy' | 'unhealthy' | 'degraded';
  message: string;
  details?: any;
}> {
  try {
    if (!redisClient) {
      return {
        status: 'unhealthy',
        message: 'Redis client not initialized'
      };
    }

    if (!isRedisAvailable()) {
      const status = redisClient.status;

      return {
        status: 'degraded',
        message: `Redis status: ${status}`,
        details: { status, isConnecting, mode: getRedisMode() }
      };
    }

    // Test with ping
    const start = Date.now();
    await redisClient.ping();
    const latency = Date.now() - start;

    const details: any = {
      latency: `${latency}ms`,
      mode: getRedisMode()
    };

    // Get info for single/sentinel mode (not available in cluster)
    if (redisClient.constructor.name !== 'Cluster') {
      try {
        const info = await redisClient.info('memory');
        const memoryMatch = info.match(/used_memory_human:(\S+)/);
        details.memory = memoryMatch ? memoryMatch[1] : 'unknown';
      } catch (err) {
        // Ignore if info command fails
      }
    }

    // Get cluster info for cluster mode
    if (redisClient.constructor.name === 'Cluster') {
      const nodes = (redisClient as any).nodes();
      details.clusterSize = nodes.length;
      details.nodes = nodes.map((node: any) => ({
        host: node.options.host,
        port: node.options.port,
        status: node.status
      }));
    }

    return {
      status: 'healthy',
      message: 'Redis is operational',
      details
    };
  } catch (error) {
    return {
      status: 'unhealthy',
      message: `Redis error: ${error instanceof Error ? error.message : 'Unknown error'}`,
      details: { error, mode: getRedisMode() }
    };
  }
}

/**
 * Flush all rate limit keys (use with caution)
 */
export async function flushRateLimitKeys(): Promise<number> {
  try {
    if (!isRedisAvailable()) {
      throw new Error('Redis not available');
    }

    const client = getRedisClient();

    // For cluster mode, we need to scan all nodes
    if (client.constructor.name === 'Cluster') {
      const nodes = (client as any).nodes('master');
      let totalDeleted = 0;

      for (const node of nodes) {
        const keys = await node.keys('ratelimit:*');
        if (keys.length > 0) {
          await node.del(...keys);
          totalDeleted += keys.length;
        }
      }

      console.log(`[Redis] Flushed ${totalDeleted} rate limit keys from cluster`);
      return totalDeleted;
    } else {
      // Single or sentinel mode
      const keys = await client.keys('ratelimit:*');

      if (keys.length === 0) {
        return 0;
      }

      await client.del(...keys);
      console.log(`[Redis] Flushed ${keys.length} rate limit keys`);
      return keys.length;
    }
  } catch (error) {
    console.error('[Redis] Error flushing rate limit keys:', error);
    throw error;
  }
}
