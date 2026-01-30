#!/bin/bash

# Redis Monitoring Script
# Monitors Redis health and rate limit keys

REDIS_HOST="${REDIS_HOST:-localhost}"
REDIS_PORT="${REDIS_PORT:-6379}"
REDIS_PASSWORD="${REDIS_PASSWORD}"

echo "Redis Monitoring Dashboard"
echo "=========================="
echo ""

# Function to run redis-cli commands
redis_cmd() {
    if [ -n "$REDIS_PASSWORD" ]; then
        redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" -a "$REDIS_PASSWORD" --no-auth-warning "$@"
    else
        redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" "$@"
    fi
}

# Check Redis connection
if ! redis_cmd PING > /dev/null 2>&1; then
    echo "❌ Cannot connect to Redis at $REDIS_HOST:$REDIS_PORT"
    exit 1
fi

echo "✓ Connected to Redis at $REDIS_HOST:$REDIS_PORT"
echo ""

# Get Redis info
echo "📊 Redis Information:"
echo "-------------------"
redis_cmd INFO SERVER | grep -E "redis_version|os|uptime_in_seconds" | sed 's/^/  /'
echo ""

echo "💾 Memory Usage:"
echo "---------------"
redis_cmd INFO MEMORY | grep -E "used_memory_human|used_memory_peak_human|maxmemory_human" | sed 's/^/  /'
echo ""

echo "🔌 Connections:"
echo "--------------"
redis_cmd INFO CLIENTS | grep -E "connected_clients|blocked_clients" | sed 's/^/  /'
echo ""

echo "📈 Stats:"
echo "--------"
redis_cmd INFO STATS | grep -E "total_commands_processed|instantaneous_ops_per_sec" | sed 's/^/  /'
echo ""

# Count rate limit keys
TOTAL_KEYS=$(redis_cmd DBSIZE | grep -oE '[0-9]+')
RATE_LIMIT_KEYS=$(redis_cmd KEYS "ratelimit:*" | wc -l)
LOGIN_KEYS=$(redis_cmd KEYS "ratelimit:login:*" | wc -l)
API_KEYS=$(redis_cmd KEYS "ratelimit:api:*" | wc -l)
BLOCKED_KEYS=$(redis_cmd KEYS "ratelimit:*:blocked" | wc -l)

echo "🔑 Rate Limit Keys:"
echo "------------------"
echo "  Total Keys: $TOTAL_KEYS"
echo "  Rate Limit Keys: $RATE_LIMIT_KEYS"
echo "  Login Keys: $LOGIN_KEYS"
echo "  API Keys: $API_KEYS"
echo "  Blocked Keys: $BLOCKED_KEYS"
echo ""

# Show some sample rate limit keys
if [ "$RATE_LIMIT_KEYS" -gt 0 ]; then
    echo "📝 Sample Rate Limit Keys (top 5):"
    echo "----------------------------------"
    redis_cmd KEYS "ratelimit:*" | head -5 | while read key; do
        if [[ $key == *":blocked" ]]; then
            TTL=$(redis_cmd TTL "$key")
            echo "  🚫 $key (blocked, expires in ${TTL}s)"
        else
            COUNT=$(redis_cmd ZCARD "$key")
            TTL=$(redis_cmd TTL "$key")
            echo "  📊 $key (count: $COUNT, expires in ${TTL}s)"
        fi
    done
fi

echo ""
echo "🔄 Refresh this view by running: watch -n 2 $0"