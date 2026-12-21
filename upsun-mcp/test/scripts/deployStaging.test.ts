import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { spawnSync } from 'child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  '.github',
  'scripts',
  'deploy-staging.sh'
);

// Stubs record their arguments and answer from files that each test writes.
const GH_STUB = `#!/usr/bin/env bash
echo "$*" > "$STUB_DIR/gh.args"
cat "$STUB_DIR/passed"
`;
const UPSUN_STUB = `#!/usr/bin/env bash
case "$1" in
  environment:info)
    case "$2" in
      head_commit) cat "$STUB_DIR/staging_head" ;;
      deployment_state.last_deployment_successful) cat "$STUB_DIR/deployed" ;;
      *) exit 2 ;;
    esac
    ;;
  push) echo "$*" > "$STUB_DIR/push.args" ;;
  environment:deploy)
    echo "$3" >> "$STUB_DIR/deploys"
    exit "$(cat "$STUB_DIR/deploy_$3" 2>/dev/null || echo 0)"
    ;;
  *) exit 2 ;;
esac
`;

describe('deploy-staging.sh', () => {
  // Each test spawns many git processes, which can take seconds on a slow disk.
  jest.setTimeout(30_000);

  let dir: string;
  let repo: string;
  let stubs: string;

  const git = (args: string[], date = '1700000000 +0000'): string => {
    const result = spawnSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      },
    });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    }
    return result.stdout.trim();
  };

  const commit = (message: string, date?: string): string => {
    git(['commit', '--allow-empty', '-q', '-m', message], date);
    return git(['rev-parse', 'HEAD']);
  };

  const run = (passed: string[], stagingHead: string, deployed = 'true') => {
    writeFileSync(join(stubs, 'passed'), passed.map(sha => `${sha}\n`).join(''));
    writeFileSync(join(stubs, 'staging_head'), `${stagingHead}\n`);
    writeFileSync(join(stubs, 'deployed'), `${deployed}\n`);
    return spawnSync('bash', [script], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        PATH: `${stubs}:${process.env.PATH}`,
        HOME: dir,
        STUB_DIR: stubs,
        UPSUN_PROJECT: 'proj',
      },
    });
  };

  // The strategies of the environment:deploy calls, in order.
  const deploys = (): string[] => {
    const file = join(stubs, 'deploys');
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
  };

  const failDeploy = (strategy: 'rolling' | 'stopstart') =>
    writeFileSync(join(stubs, `deploy_${strategy}`), '1\n');

  const pushed = (): string | undefined => {
    const file = join(stubs, 'push.args');
    return existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'deploy-staging-'));
    repo = join(dir, 'repo');
    stubs = join(dir, 'bin');
    mkdirSync(repo);
    mkdirSync(stubs);
    writeFileSync(join(stubs, 'gh'), GH_STUB);
    writeFileSync(join(stubs, 'upsun'), UPSUN_STUB);
    chmodSync(join(stubs, 'gh'), 0o755);
    chmodSync(join(stubs, 'upsun'), 0o755);
    git(['init', '-q']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const mainLine = () => {
    const c1 = commit('c1');
    const c2 = commit('c2');
    const c3 = commit('c3');
    git(['update-ref', 'refs/remotes/origin/main', c3]);
    return { c1, c2, c3 };
  };

  it('pushes the head of main when its CI passed', () => {
    const { c1, c3 } = mainLine();

    const result = run([c1, c3], c1);

    expect(result.status).toBe(0);
    expect(pushed()).toBe(`push ${c3} --target staging --project proj --wait`);
    expect(deploys()).toEqual(['rolling']);
    expect(readFileSync(join(stubs, 'gh.args'), 'utf8')).toContain(
      '--workflow ci.yml --branch main --event push --status success'
    );
  });

  it('pushes the newest commit with a passed CI when the head has none', () => {
    // The head of main can still run CI, or can have failed it.
    const { c1, c2 } = mainLine();

    const result = run([c2, c1], c1);

    expect(result.status).toBe(0);
    expect(pushed()).toBe(`push ${c2} --target staging --project proj --wait`);
  });

  it('ignores a passed commit that is not on the first-parent line of main', () => {
    // A commit of a merged branch passed CI as a push, but main only reached it through a merge.
    // The side commit is newer than c1, so a walk by date would reach it first.
    const c1 = commit('c1', '1700000000 +0000');
    git(['checkout', '-q', '-b', 'feature']);
    const side = commit('side', '1700000300 +0000');
    git(['checkout', '-q', '-']);
    git(['merge', '-q', '--no-ff', '-m', 'merge', 'feature'], '1700000600 +0000');
    git(['update-ref', 'refs/remotes/origin/main', git(['rev-parse', 'HEAD'])]);

    const result = run([side, c1], c1);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`contains ${c1}: nothing to push`);
    expect(pushed()).toBeUndefined();
  });

  it('skips the push but deploys staged changes when staging already contains the newest passed commit', () => {
    // An earlier run can have pushed the commit and then failed before its deployment.
    const { c2, c3 } = mainLine();

    const result = run([c2], c3);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Staging has ${c3}, which contains ${c2}: nothing to push.`);
    expect(pushed()).toBeUndefined();
    expect(deploys()).toEqual(['rolling']);
  });

  it('deploys with stop-start when the rolling deployment fails', () => {
    const { c1, c3 } = mainLine();
    failDeploy('rolling');

    const result = run([c3], c1);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('The rolling deployment failed: deploying with stop-start.');
    expect(deploys()).toEqual(['rolling', 'stopstart']);
  });

  it('fails when the rolling and the stop-start deployments both fail', () => {
    const { c1, c3 } = mainLine();
    failDeploy('rolling');
    failDeploy('stopstart');

    const result = run([c3], c1);

    expect(result.status).toBe(1);
    expect(deploys()).toEqual(['rolling', 'stopstart']);
  });

  it('fails when the last staging deployment failed after the deploy step', () => {
    // After a failed rolling deployment, the stop-start fallback may find nothing staged and exit 0.
    const { c2, c3 } = mainLine();
    failDeploy('rolling');

    const result = run([c2], c3, 'false');

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      'The last staging deployment failed. Fix the cause, then run: upsun environment:redeploy --environment staging --project proj'
    );
  });

  it('fails when no commit of main passed CI', () => {
    const { c1 } = mainLine();

    const result = run(['0'.repeat(40)], c1);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      'No commit of origin/main has a successful CI/CD Pipeline run.'
    );
    expect(pushed()).toBeUndefined();
  });

  it('fails when the staging commit is unknown', () => {
    // A staging commit that is not in the checkout, for example after a push from another repository.
    const { c3 } = mainLine();
    const unknown = 'f'.repeat(40);

    const result = run([c3], unknown);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`Cannot compare ${c3} with the staging commit ${unknown}.`);
    expect(pushed()).toBeUndefined();
  });

  it('fails when the push fails', () => {
    const { c1, c3 } = mainLine();
    writeFileSync(
      join(stubs, 'upsun'),
      UPSUN_STUB.replace('push) echo "$*" > "$STUB_DIR/push.args" ;;', 'push) exit 1 ;;')
    );

    const result = run([c3], c1);

    expect(result.status).toBe(1);
    expect(deploys()).toEqual([]);
  });
});
