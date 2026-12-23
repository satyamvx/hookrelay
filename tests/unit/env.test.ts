import { EnvValidationError, baseEnvSchema, booleanish, loadEnv } from '@hookrelay/core';
import { z } from 'zod';

describe('env loading', () => {
  const valid = {
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    REDIS_URL: 'redis://localhost:6379',
  };

  it('applies defaults for optional variables', () => {
    const env = loadEnv(baseEnvSchema, valid);
    expect(env.NODE_ENV).toBe('development');
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.SERVICE_NAME).toBe('hookrelay');
  });

  it('fails fast with a readable report when a required variable is missing', () => {
    try {
      loadEnv(baseEnvSchema, { REDIS_URL: 'redis://localhost:6379' });
      throw new Error('expected loadEnv to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      const issues = (error as EnvValidationError).issues.join(' ');
      expect(issues).toContain('DATABASE_URL');
    }
  });

  it('reports every broken variable at once', () => {
    const schema = z.object({
      A: z.string().min(2),
      B: z.string().min(2),
    });
    try {
      loadEnv(schema, { A: 'x', B: 'y' });
      throw new Error('expected loadEnv to throw');
    } catch (error) {
      const issues = (error as EnvValidationError).issues;
      expect(issues).toHaveLength(2);
    }
  });

  it('parses textual booleans', () => {
    expect(booleanish.parse('true')).toBe(true);
    expect(booleanish.parse('1')).toBe(true);
    expect(booleanish.parse('false')).toBe(false);
    expect(booleanish.parse('0')).toBe(false);
  });
});
