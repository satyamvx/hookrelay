import { Writable } from 'node:stream';
import { createLogger } from '@hookrelay/core';

describe('structured logging', () => {
  it('redacts secrets before they reach the stream', async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });

    const logger = createLogger({ service: 'test', level: 'info', stream: sink });
    logger.info({ authorization: 'Bearer super-secret', apiKey: 'hrk_live_abcdef', event: 'ok' }, 'test message');

    await new Promise((resolve) => sink.end(resolve));
    const output = lines.join('');

    expect(output).not.toContain('super-secret');
    expect(output).not.toContain('hrk_live_abcdef');
    expect(output).toContain('[redacted]');
    expect(output).toContain('"event":"ok"');
  });

  it('emits the service name on every line', async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const logger = createLogger({ service: 'hookrelay-api', level: 'info', stream: sink });
    logger.info('hello');
    await new Promise((resolve) => sink.end(resolve));
    expect(lines.join('')).toContain('"service":"hookrelay-api"');
  });
});
