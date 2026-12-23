import { postgresPoolConfig, postgresSchemaFrom } from '@api/repository/repository.service';
import { describe, expect, it } from 'vitest';

describe('postgresSchemaFrom', () => {
  it('reads the schema query parameter', () => {
    expect(postgresSchemaFrom('postgresql://user:pass@db:5432/evolution?schema=evolution_api')).toBe('evolution_api');
  });

  it('reads it next to other parameters', () => {
    expect(postgresSchemaFrom('postgresql://user:pass@db:5432/evolution?sslmode=require&schema=tenant_a')).toBe(
      'tenant_a',
    );
  });

  it('returns undefined without a schema parameter, so the adapter keeps its default', () => {
    expect(postgresSchemaFrom('postgresql://user:pass@db:5432/evolution')).toBeUndefined();
    expect(postgresSchemaFrom('postgresql://user:pass@db:5432/evolution?schema=')).toBeUndefined();
  });

  it('returns undefined for a value that is not a URL', () => {
    expect(postgresSchemaFrom('not a url')).toBeUndefined();
  });
});

describe('postgresPoolConfig', () => {
  const base = 'postgresql://user:pass@db:5432/evolution';

  it('makes raw SQL use the schema of the URI, as model queries do', () => {
    expect(postgresPoolConfig(`${base}?schema=evolution_api`)).toEqual({
      connectionString: `${base}?schema=evolution_api`,
      options: '-c search_path=evolution_api',
    });
  });

  it('leaves the default search path alone without a schema or with public', () => {
    expect(postgresPoolConfig(base)).toEqual({ connectionString: base });
    expect(postgresPoolConfig(`${base}?schema=public`)).toEqual({ connectionString: `${base}?schema=public` });
  });

  it('quotes a schema name that is not a plain identifier', () => {
    expect(postgresPoolConfig(`${base}?schema=tenant-a`).options).toBe('-c search_path="tenant-a"');
    expect(postgresPoolConfig(`${base}?schema=Tenant%20A`).options).toBe('-c search_path="Tenant\\ A"');
  });

  it('keeps options already given in the URI', () => {
    const uri = `${base}?schema=evolution_api&options=-c%20statement_timeout%3D5000`;

    expect(postgresPoolConfig(uri)).toEqual({ connectionString: uri });
  });
});
