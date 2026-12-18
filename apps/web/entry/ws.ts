import Redis from 'ioredis'
import { loadConfig } from '../src/relay/config.ts'
import { createRedisBus } from '../src/relay/redis.ts'
import { createRelay } from '../src/relay/relay.ts'

const config = loadConfig(process.env)

export default createRelay({ config, bus: createRedisBus(config.redisUrl, Redis) })
