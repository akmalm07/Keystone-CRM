import { spawnSync } from 'node:child_process';

const e = process.env;
const actions = {
  build: [
    'builds', 'submit', '--project', e.GOOGLE_CLOUD_PROJECT,
    '--config', 'infra/cloud-run/cloudbuild.yaml',
    '--gcs-source-staging-dir', e.KEYSTONE_BUILD_SOURCE,
    '--service-account', e.KEYSTONE_BUILD_SA,
    '--substitutions', `_IMAGE=${e.KEYSTONE_IMAGE}`,
    '--suppress-logs', '--quiet', '.',
  ],
  migrate: [
    'run', 'jobs', 'execute', e.KEYSTONE_MIGRATE_JOB,
    '--project', e.GOOGLE_CLOUD_PROJECT, '--region', e.KEYSTONE_RUN_REGION, '--wait', '--quiet',
  ],
};

const args = actions[process.argv[2]];
if (!args || args.some(arg => !arg || !/^[a-zA-Z0-9_./:=,-]+$/.test(arg))) {
  throw new Error('Cloud deployment command has missing or invalid inputs.');
}

const result = spawnSync('gcloud', args, { stdio: 'inherit', shell: process.platform === 'win32' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
