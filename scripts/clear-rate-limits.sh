#!/bin/bash

# Clear Rate Limits Script
# Clears rate limit keys from Redis

REDIS_HOST="${REDIS_HOST:-localhost}"
REDIS_PORT="${REDIS_PORT:-6379}"
REDIS_PASSWORD="${REDIS_PASSWORD}"

echo "Clear Rate Limits"
echo "================="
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

# Count keys before
BEFORE=$(redis_cmd KEYS "ratelimit:*" | wc -l)
echo "Found $BEFORE rate limit keys"

if [ "$BEFORE" -eq 0 ]; then
    echo "No rate limit keys to clear"
    exit 0
fi

# Ask for confirmation
read -p "Are you sure you want to clear all rate limit keys? (y/N) " -n 1 -r
echo ""

if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    echo "Aborted"
    exit 0
fi

# Delete all rate limit keys
echo "Clearing rate limit keys..."

# Simple approach: loop through and delete each key
redis_cmd KEYS "ratelimit:*" | while read -r key; do
    if [ -n "$key" ]; then
        redis_cmd DEL "$key" > /dev/null
    fi
done

# Count keys after
AFTER=$(redis_cmd KEYS "ratelimit:*" | wc -l)
CLEARED=$((BEFORE - AFTER))

echo "✓ Cleared $CLEARED rate limit keys"
echo "Remaining: $AFTER"