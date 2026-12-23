import { ConfigService, Database } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

export class Query<T> {
  where?: T;
  sort?: 'asc' | 'desc';
  page?: number;
  offset?: number;
}

// The Postgres driver adapter ignores the `schema` query parameter that `prisma migrate` honors, so it is passed explicitly.
export function postgresSchemaFrom(connectionString: string): string | undefined {
  try {
    return new URL(connectionString).searchParams.get('schema') || undefined;
  } catch {
    return undefined;
  }
}

function searchPathOption(schema: string): string {
  const identifier = /^[a-z_][a-z0-9_]*$/.test(schema) ? schema : `"${schema.replace(/"/g, '""')}"`;
  return `-c search_path=${identifier.replace(/[\\\s]/g, (character) => `\\${character}`)}`;
}

/**
 * Pool settings that make raw SQL use the schema of the URI, which the adapter applies only to model queries.
 */
export function postgresPoolConfig(connectionString: string): { connectionString: string; options?: string } {
  const schema = postgresSchemaFrom(connectionString);
  if (!schema || schema === 'public' || new URL(connectionString).searchParams.has('options')) {
    return { connectionString };
  }
  return { connectionString, options: searchPathOption(schema) };
}

// Prisma 7 exige driver adapter. Seleciona o adapter conforme DATABASE_PROVIDER.
function createPrismaAdapter(connectionString: string) {
  const provider = process.env.DATABASE_PROVIDER ?? 'postgresql';
  if (provider === 'mysql') {
    return new PrismaMariaDb(connectionString);
  }
  // postgresql e psql_bouncer usam o adapter do Postgres
  const schema = postgresSchemaFrom(connectionString);
  const pool = provider === 'postgresql' ? postgresPoolConfig(connectionString) : connectionString;
  return new PrismaPg(pool, schema ? { schema } : undefined);
}

export class PrismaRepository extends PrismaClient {
  constructor(private readonly configService: ConfigService) {
    super({ adapter: createPrismaAdapter(configService.get<Database>('DATABASE').CONNECTION.URI) });
  }

  private readonly logger = new Logger('PrismaRepository');

  public async onModuleInit() {
    await this.$connect();
    this.logger.info('Repository:Prisma - ON');
  }

  public async onModuleDestroy() {
    await this.$disconnect();
    this.logger.warn('Repository:Prisma - OFF');
  }
}
