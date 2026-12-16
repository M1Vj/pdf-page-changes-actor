import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const actor = '/acts/m1vj~pdf-page-changes';
const repository = 'M1Vj/pdf-page-changes-actor';

async function request(url, token, method = 'GET', body) {
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(90_000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error('Deployment API returned HTTP ' + response.status);
  return response.json();
}

async function verifyMain(sha) {
  const get = path => request('https://api.github.com/repos/' + repository + path, process.env.GITHUB_TOKEN);
  const head = await get('/commits/main');
  if (head.sha !== sha) throw new Error('Stale main commit');
  const runs = await get('/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=' + sha);
  if (!runs.workflow_runs?.some(run => run.head_sha === sha && run.conclusion === 'success')) {
    throw new Error('Missing successful main CI run');
  }
}

export async function deploy(sha, api, verify = verifyMain, wait = pause) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid SHA');
  await verify(sha);
  let build = await api(actor + '/builds?version=1.0&tag=staging&waitForFinish=60', 'POST');
  const id = build.id;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9]+$/.test(id)) throw new Error('Invalid staging build ID');
  for (let i = 0; i < 36 && ['READY', 'RUNNING'].includes(build.status); i++) {
    await wait(5000);
    build = await api('/actor-builds/' + id);
  }
  if (build.status !== 'SUCCEEDED' || build.id !== id || build.gitCommitId !== sha ||
      typeof build.imageDigest !== 'string' || !build.imageDigest.trim()) {
    throw new Error('Staging build failed SHA, digest or status verification');
  }
  await verify(sha);
  const promoted = await api(actor, 'PUT', { taggedBuilds: { latest: { buildId: id } } });
  if (promoted.taggedBuilds?.latest?.buildId !== id) throw new Error('Latest build verification failed');
  return id;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { APIFY_TOKEN, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_SHA } = process.env;
  if (!APIFY_TOKEN) {
    console.log('::notice::APIFY_TOKEN is not configured. Skipping deployment.');
  } else {
    if (GITHUB_REPOSITORY !== repository || !GITHUB_TOKEN) throw new Error('Unexpected deployment context');
    const api = async (path, method, body) =>
      (await request('https://api.apify.com/v2' + path, APIFY_TOKEN, method, body)).data;
    const id = await deploy(GITHUB_SHA, api);
    console.log('Verified latest build ' + id + ' for ' + GITHUB_SHA);
  }
}
