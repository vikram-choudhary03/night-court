import { describe, expect, it } from 'vitest';
import { readChannels } from './config.js';

const SLACK = 'https://hooks.slack.test/services/T000/B000/placeholder';
const DISCORD = 'https://discord.test/api/webhooks/000/placeholder';

describe('readChannels', () => {
  it('reads both webhook URLs from the environment', () => {
    expect(readChannels({ SLACK_WEBHOOK_URL: SLACK, DISCORD_WEBHOOK_URL: DISCORD })).toEqual({
      slack: SLACK,
      discord: DISCORD,
    });
  });

  it('treats unset and blank values as off', () => {
    expect(readChannels({ SLACK_WEBHOOK_URL: '   ', DISCORD_WEBHOOK_URL: undefined })).toEqual({
      slack: undefined,
      discord: undefined,
    });
  });

  it('rejects a non-https URL and names only the variable', () => {
    expect(() => readChannels({ SLACK_WEBHOOK_URL: 'http://hooks.test/secret' })).toThrow(
      /^SLACK_WEBHOOK_URL must be an https URL$/,
    );
  });
});
