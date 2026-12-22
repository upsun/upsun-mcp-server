import { execFileSync } from 'node:child_process';

const INSTALL_HINT: Record<string, string> = {
  upsunstg: 'Install it with `upsun config:install https://assets.upsun.com/cli/config-stg.yaml`.',
  upsun: 'Install it from https://github.com/upsun/cli#install.',
};

/** Returns an access token from `<cli> auth:token`. Error messages never contain the token. */
export function cliAccessToken(cli: string): string {
  let output: string;
  try {
    output = execFileSync(cli, ['auth:token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stderr?: string };
    if (err.code === 'ENOENT') {
      throw new Error(`${cli} is not installed. ${INSTALL_HINT[cli] ?? ''}`.trim());
    }
    throw new Error(
      `\`${cli} auth:token\` failed; run \`${cli} login\`. ${err.stderr ?? ''}`.trim()
    );
  }

  const token = output.trim();
  if (token.split('.').length !== 3) {
    throw new Error(`\`${cli} auth:token\` did not print a JWT access token`);
  }
  return token;
}

/** Makes the CLI replace an access token that the platform refused, and returns the new token. */
export async function renewCliAccessToken(cli: string, refused: string): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      // The CLI renews its token when the API answers 401; auth:token alone prints the cached one.
      execFileSync(cli, ['api:curl', '/users/me'], { stdio: 'ignore' });
    } catch {
      // The renewal can fail just after the revocation: try again.
    }
    const token = cliAccessToken(cli);
    if (token !== refused) {
      return token;
    }
    await new Promise(resolve => setTimeout(resolve, 1_500));
  }
  throw new Error(`${cli} did not renew its access token`);
}
