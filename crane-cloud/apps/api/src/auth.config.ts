import { Pool } from 'pg'
import { createAuth } from './auth.js'
import { loadConfig } from './config.js'

const config = loadConfig()
export const auth = createAuth(new Pool({ connectionString: config.databaseUrl }), config)
