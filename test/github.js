import test, { describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { RequestError } from '@octokit/request-error';
import GitHub from '../lib/plugin/github/GitHub.js';
import { getResolvedIssuesFromChangelog, getSearchQueries } from '../lib/plugin/github/util.js';
import { factory, runTasks } from './util/index.js';
import {
  interceptAuthentication,
  interceptCollaborator,
  interceptListReleases,
  interceptCreate,
  interceptUpdate,
  interceptPublish,
  interceptAsset
} from './stub/github.js';
import { mockFetch } from './util/mock.js';

const toCommand = command => (Array.isArray(command) ? command.join(' ') : command);

describe('github', () => {
  const tokenRef = 'GITHUB_TOKEN';
  const pushRepo = 'git://github.com/user/repo';
  const host = 'github.com';
  const git = { changelog: '' };
  const requestErrorOptions = { request: { url: '', headers: {} }, response: { headers: {} } };

  const [mocker, api, assets, example, custom] = mockFetch([
    'https://api.github.com',
    'https://uploads.github.com',
    'https://github.example.org/api/v3',
    'https://custom.example.org/api/v3'
  ]);

  before(() => {
    mocker.mockGlobal();
  });

  afterEach(() => {
    mocker.clearAll();
  });

  after(() => {
    mocker.unmockGlobal();
  });

  test('should check token and perform checks', async () => {
    const tokenRef = 'MY_GITHUB_TOKEN';
    const options = { github: { release: true, tokenRef, pushRepo } };
    const github = await factory(GitHub, { options });

    interceptAuthentication(api);
    interceptCollaborator(api);
    await assert.doesNotReject(github.init());
  });

  test('should check token and warn', async () => {
    const tokenRef = 'MY_GITHUB_TOKEN';
    const options = { github: { release: true, tokenRef, pushRepo } };
    const github = await factory(GitHub, { options });
    delete process.env[tokenRef];

    await assert.doesNotReject(github.init());

    assert.equal(
      github.log.warn.mock.calls[0].arguments[0],
      'Environment variable "MY_GITHUB_TOKEN" is required for automated GitHub Releases.'
    );
    assert.equal(github.log.warn.mock.calls[1].arguments[0], 'Falling back to web-based GitHub Release.');
  });

  test('should release and upload assets', async t => {
    const options = {
      git,
      github: {
        pushRepo,
        tokenRef,
        release: true,
        releaseName: 'Release ${tagName}',
        releaseNotes: 'echo Custom notes',
        assets: 'test/resources/file-v${version}.txt'
      }
    };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve('');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      return original(...args);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);
    interceptCreate(api, { body: { tag_name: '2.0.2', name: 'Release 2.0.2', body: 'Custom notes', draft: true } });
    interceptAsset(assets, { body: '*' });
    interceptPublish(api, { body: { tag_name: '2.0.2' } });

    await runTasks(github);

    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://github.com/user/repo/releases/tag/2.0.2');
  });

  test('should keep release as draft when draft:true with assets', async t => {
    const options = {
      git,
      github: {
        pushRepo,
        tokenRef,
        release: true,
        releaseName: 'Release ${tagName}',
        releaseNotes: 'echo Custom notes',
        draft: true,
        assets: 'test/resources/file-v${version}.txt'
      }
    };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve('');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      return original(...args);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);
    interceptCreate(api, {
      body: { tag_name: '2.0.2', name: 'Release 2.0.2', body: 'Custom notes', draft: true }
    });
    interceptAsset(assets, { body: '*' });

    await runTasks(github);

    const execLabels = github.log.exec.mock.calls.map(c => c.arguments[0]);
    assert(!execLabels.some(label => /updateRelease \(publish/.test(label)));
    const { isReleased } = github.getContext();
    assert(isReleased);
  });

  test('should create release without draft flow when no assets', async t => {
    const options = {
      git,
      github: {
        pushRepo,
        tokenRef,
        release: true,
        releaseName: 'Release ${tagName}',
        releaseNotes: 'echo Custom notes'
      }
    };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve('');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      return original(...args);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);
    interceptCreate(api, {
      body: { tag_name: '2.0.2', name: 'Release 2.0.2', body: 'Custom notes', draft: false }
    });

    await runTasks(github);

    const execLabels = github.log.exec.mock.calls.map(c => c.arguments[0]);
    assert(!execLabels.some(label => /updateRelease \(publish/.test(label)));
    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://github.com/user/repo/releases/tag/2.0.2');
  });

  test('should create a pre-release and draft release notes', async t => {
    const options = {
      git,
      github: {
        pushRepo,
        tokenRef,
        release: true,
        releaseName: 'Release ${tagName}',
        preRelease: true,
        draft: true
      }
    };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve('');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      return original(...args);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);
    interceptCreate(api, { body: { tag_name: '2.0.2', name: 'Release 2.0.2', prerelease: true, draft: true } });

    await runTasks(github);

    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://github.com/user/repo/releases/tag/2.0.2');
  });

  test('should create auto-generated release notes', async t => {
    const options = {
      git,
      github: {
        pushRepo,
        tokenRef,
        release: true,
        releaseName: 'Release ${tagName}',
        autoGenerate: true
      }
    };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      return original(...args);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);
    interceptCreate(api, {
      body: { tag_name: '2.0.2', name: 'Release 2.0.2', generate_release_notes: true, body: '' }
    });

    await runTasks(github);

    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://github.com/user/repo/releases/tag/2.0.2');
  });

  test('should update release and upload assets', async t => {
    const asset = 'file1';
    const options = {
      increment: false,
      git,
      github: {
        update: true,
        pushRepo,
        tokenRef,
        release: true,
        releaseName: 'Release ${tagName}',
        releaseNotes: 'echo Custom notes',
        assets: `test/resources/${asset}`
      }
    };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve('');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      if (toCommand(args[0]) === 'git rev-list 2.0.1 --tags --max-count=1') return Promise.resolve('a123456');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      return original(...args);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);
    interceptListReleases(api, { tag_name: '2.0.1' });
    interceptUpdate(api, { body: { tag_name: '2.0.1', name: 'Release 2.0.1', body: 'Custom notes' } });
    interceptAsset(assets, { body: asset });

    await runTasks(github);

    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://github.com/user/repo/releases/tag/2.0.1');
  });

  test('should create custom release notes using releaseNotes function', async t => {
    const options = {
      git,
      github: {
        pushRepo,
        tokenRef,
        release: true,
        releaseName: 'Release ${tagName}',
        releaseNotes(context) {
          return `Custom notes for tag ${context.tagName}`;
        }
      }
    };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      return original(...args);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);
    interceptCreate(api, {
      body: { tag_name: '2.0.2', name: 'Release 2.0.2', body: 'Custom notes for tag 2.0.2' }
    });

    await runTasks(github);

    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://github.com/user/repo/releases/tag/2.0.2');
  });

  describe('releaseNotes object', () => {
    const releaseNotes = {
      commit: '* ${commit.subject} (${sha}){ - thanks @${author.login}!}',
      excludeMatches: ['john']
    };
    const releaseName = 'Release ${tagName}';
    const options = { increment: false, git, github: { pushRepo, tokenRef, release: true, releaseName, releaseNotes } };
    const commits = [
      { sha: 'b123456', commit: { message: 'Fix bug\n\nDetails' }, author: { login: 'jane' } },
      { sha: 'c123456', commit: { message: 'Add feature' }, author: { login: 'john' } },
      { sha: 'a123456', commit: { message: 'Release 2.0.1' }, author: { login: 'john' } }
    ];
    const body = '* Fix bug (b123456) - thanks @jane!\n* Add feature (c123456)';

    test('should render commits since the latest tag', async t => {
      const github = await factory(GitHub, { options });
      const original = github.shell.exec.bind(github.shell);
      t.mock.method(github.shell, 'exec', (...args) => {
        if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.0');
        if (toCommand(args[0]) === 'git rev-list 2.0.0 --tags --max-count=1') return Promise.resolve('d123456');
        if (toCommand(args[0]) === 'git describe --tags --abbrev=0 d123456^') return Promise.resolve('1.9.9');
        if (toCommand(args[0]) === 'git rev-list 2.0.0..HEAD --count') return Promise.resolve('3');
        return original(...args);
      });

      interceptAuthentication(api);
      interceptCollaborator(api);
      api.get('/repos/user/repo/compare/2.0.0...HEAD', { status: 200, body: { commits } });
      interceptCreate(api, { body: { tag_name: '2.0.0', name: 'Release 2.0.0', body } });

      await runTasks(github);

      assert(github.getContext('isReleased'));
    });

    test('should render commits between the previous and the latest tag if the latest tag is at HEAD', async t => {
      const github = await factory(GitHub, { options });
      const original = github.shell.exec.bind(github.shell);
      t.mock.method(github.shell, 'exec', (...args) => {
        if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
        if (toCommand(args[0]) === 'git rev-list 2.0.1 --tags --max-count=1') return Promise.resolve('a123456');
        if (toCommand(args[0]) === 'git describe --tags --abbrev=0 a123456^') return Promise.resolve('2.0.0');
        if (toCommand(args[0]) === 'git rev-list 2.0.1..HEAD --count') return Promise.resolve('0');
        return original(...args);
      });

      interceptAuthentication(api);
      interceptCollaborator(api);
      api.get('/repos/user/repo/compare/2.0.0...2.0.1', { status: 200, body: { commits } });
      interceptCreate(api, { body: { tag_name: '2.0.1', name: 'Release 2.0.1', body } });

      await runTasks(github);

      assert(github.getContext('isReleased'));
    });
  });

  test('should create new release for unreleased tag', async t => {
    const options = {
      increment: false,
      git,
      github: {
        update: true,
        pushRepo,
        tokenRef,
        release: true,
        releaseName: 'Release ${tagName}',
        releaseNotes: 'echo Custom notes'
      }
    };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve('');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      if (toCommand(args[0]) === 'git rev-list 2.0.1 --tags --max-count=1') return Promise.resolve('b123456');
      if (toCommand(args[0]) === 'git describe --tags --abbrev=0 b123456^') return Promise.resolve('2.0.1');
      return original(...args);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);
    interceptListReleases(api, { tag_name: '2.0.0' });
    interceptCreate(api, { body: { tag_name: '2.0.1', name: 'Release 2.0.1', body: 'Custom notes' } });

    await runTasks(github);

    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://github.com/user/repo/releases/tag/2.0.1');
  });

  test('should release to enterprise host', async t => {
    const options = { git, github: { tokenRef, pushRepo: 'git://github.example.org/user/repo' } };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (toCommand(args[0]) === 'git remote get-url origin')
        return Promise.resolve(`https://github.example.org/user/repo`);
      if (toCommand(args[0]) === 'git config --get remote.origin.url')
        return Promise.resolve('https://github.example.org/user/repo');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('1.0.0');
      return original(...args);
    });

    interceptAuthentication(example);
    interceptCollaborator(example);
    interceptCreate(example, {
      api: 'https://github.example.org/api/v3',
      host: 'github.example.org',
      body: { tag_name: '1.0.1' }
    });

    await runTasks(github);

    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://github.example.org/user/repo/releases/tag/1.0.1');
  });

  test('should use the public GitHub API for a rewritten SSH remote', async t => {
    const github = await factory(GitHub, {
      options: { github: { pushRepo: 'origin', tokenRef, skipChecks: true } }
    });
    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (toCommand(args[0]) === 'git remote get-url origin')
        return Promise.resolve('ssh://git@ssh.github.com:443/user/repo.git');
      return original(...args);
    });

    await github.init();

    assert.equal(github.client.request.endpoint.DEFAULTS.baseUrl, 'https://api.github.com');
    assert.equal(github.config.getContext('repo.host'), 'github.com');
    assert.equal(github.getContext('repo.remote'), 'ssh://git@ssh.github.com:443/user/repo.git');
  });

  test('should release to alternative host and proxy', async t => {
    const options = {
      git,
      github: {
        tokenRef,
        pushRepo: `git://custom.example.org/user/repo`,
        host: 'custom.example.org',
        proxy: 'http://proxy:8080'
      }
    };
    const github = await factory(GitHub, { options });
    const agent = github.client.request.endpoint.DEFAULTS.request.agent;

    assert.equal(await agent.getProxyForUrl('https://custom.example.org/api/v3'), 'http://proxy:8080');

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve('');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('1.0.0');
      return original(...args);
    });

    interceptAuthentication(custom);
    interceptCollaborator(custom);
    interceptCreate(custom, {
      api: 'https://custom.example.org/api/v3',
      host: 'custom.example.org',
      body: { tag_name: '1.0.1' }
    });

    await runTasks(github);

    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://custom.example.org/user/repo/releases/tag/1.0.1');
    assert.equal(github.options.proxy, 'http://proxy:8080');
  });

  test('should release to git.pushRepo', async t => {
    const options = { git: { pushRepo: 'upstream', changelog: '' }, github: { tokenRef, skipChecks: true } };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve('');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('1.0.0');
      if (toCommand(args[0]) === 'git remote get-url upstream')
        return Promise.resolve('https://custom.example.org/user/repo');
      return original(...args);
    });

    interceptCreate(custom, {
      api: 'https://custom.example.org/api/v3',
      host: 'custom.example.org',
      body: { tag_name: '1.0.1' }
    });

    await runTasks(github);

    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://custom.example.org/user/repo/releases/tag/1.0.1');
  });

  const testSkipOnActions = process.env.GITHUB_ACTIONS ? test.skip : test;

  testSkipOnActions('should throw for unauthenticated user', async t => {
    const options = { github: { tokenRef, pushRepo, host } };
    const github = await factory(GitHub, { options });

    const getAuthenticated = t.mock.method(github.client.users, 'getAuthenticated', () => {
      throw new RequestError('Bad credentials', 401, requestErrorOptions);
    });

    await assert.rejects(runTasks(github), {
      message: /Could not authenticate with GitHub using environment variable "GITHUB_TOKEN"/
    });

    assert.equal(getAuthenticated.mock.callCount(), 1);
  });

  testSkipOnActions('should throw for non-collaborator', async t => {
    const options = { github: { tokenRef, pushRepo, host } };
    const github = await factory(GitHub, { options });

    t.mock.method(github.client.repos, 'checkCollaborator', () => {
      throw new RequestError('HttpError', 401, requestErrorOptions);
    });

    interceptAuthentication(api, { username: 'john' });

    await assert.rejects(runTasks(github), /User john is not a collaborator for user\/repo/);
  });

  test('should skip authentication and collaborator checks when running on GitHub Actions', async t => {
    const { GITHUB_ACTIONS, GITHUB_ACTOR } = process.env;
    if (!GITHUB_ACTIONS) {
      process.env.GITHUB_ACTIONS = 1;
      process.env.GITHUB_ACTOR = 'webpro';
    }

    const options = { github: { tokenRef } };
    const github = await factory(GitHub, { options });
    const authStub = t.mock.method(github, 'isAuthenticated');
    const collaboratorStub = t.mock.method(github, 'isCollaborator');

    await assert.doesNotReject(github.init());

    assert.equal(authStub.mock.callCount(), 0);
    assert.equal(collaboratorStub.mock.callCount(), 0);
    assert.equal(github.getContext('username'), process.env.GITHUB_ACTOR);

    if (!GITHUB_ACTIONS) {
      process.env.GITHUB_ACTIONS = GITHUB_ACTIONS || '';
      process.env.GITHUB_ACTOR = GITHUB_ACTOR || '';
    }
  });

  test('should handle octokit client error (without retries)', async t => {
    const github = await factory(GitHub, { options: { github: { tokenRef, pushRepo, host } } });
    const createRelease = t.mock.method(github.client.repos, 'createRelease', () => {
      throw new RequestError('Not found', 404, requestErrorOptions);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);

    await assert.rejects(runTasks(github), /404 \(Not found\)/);

    assert.equal(createRelease.mock.callCount(), 1);
  });

  test('should handle octokit client error (with retries)', async t => {
    const options = { github: { tokenRef, pushRepo, host, retryMinTimeout: 0 } };
    const github = await factory(GitHub, { options });

    const createRelease = t.mock.method(github.client.repos, 'createRelease', () => {
      throw new RequestError('Request failed', 500, requestErrorOptions);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);

    await assert.rejects(runTasks(github), /500 \(Request failed\)/);

    assert.equal(createRelease.mock.callCount(), 3);
  });

  test('should not call octokit client in dry run', async t => {
    const options = {
      'dry-run': true,
      git,
      github: { tokenRef, pushRepo, releaseName: 'R ${version}', assets: ['*'] }
    };
    const github = await factory(GitHub, { options });

    const get = t.mock.getter(github, 'client');
    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve('');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('v1.0.0');
      return original(...args);
    });

    await runTasks(github);

    assert.equal(get.mock.callCount(), 0);
    assert.equal(github.log.exec.mock.calls[1].arguments[0], 'octokit repos.createRelease "R 1.0.1" (v1.0.1)');
    assert.equal(github.log.exec.mock.calls.at(-2).arguments[0], 'octokit repos.uploadReleaseAssets');
    assert.equal(github.log.exec.mock.calls.at(-1).arguments[0], 'octokit repos.updateRelease (publish v1.0.1)');
    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://github.com/user/repo/releases/tag/v1.0.1');
  });

  test('should build release URLs from an SSH-over-443 remote', async t => {
    const github = await factory(GitHub, {
      options: {
        'dry-run': true,
        git,
        github: {
          tokenRef,
          pushRepo: 'ssh://git@ssh.github.com:443/user/repo.git',
          releaseName: 'Release ${version}'
        }
      }
    });
    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('1.0.0');
      return original(...args);
    });

    await runTasks(github);

    assert.equal(github.getContext('releaseUrl'), 'https://github.com/user/repo/releases/tag/1.0.1');
    assert.equal(
      await github.generateWebUrl(),
      'https://github.com/user/repo/releases/new?tag=1.0.1&title=Release+1.0.1&body=&prerelease=false'
    );
  });

  test('should use the configured host in the release URL fallback', async () => {
    const github = await factory(GitHub, { options: { github: { host: 'web.example.org' } } });
    github.setContext({ repo: { host: 'ghe.example.org', repository: 'user/repo' } });

    assert.equal(github.getReleaseUrlFallback('v1.2.3'), 'https://web.example.org/user/repo/releases/tag/v1.2.3');
  });

  test('should generate GitHub web release url', async t => {
    const options = {
      github: {
        pushRepo,
        release: true,
        web: true,
        releaseName: 'Release ${tagName}',
        releaseNotes: 'echo Custom notes'
      }
    };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve('');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      return original(...args);
    });

    await runTasks(github);

    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(
      releaseUrl,
      'https://github.com/user/repo/releases/new?tag=2.0.2&title=Release+2.0.2&body=Custom+notes&prerelease=false'
    );
  });

  test('should generate GitHub web release url for enterprise host', async t => {
    const options = {
      git,
      github: {
        pushRepo: 'git@custom.example.org:user/repo',
        release: true,
        web: true,
        host: 'custom.example.org',
        releaseName: 'The Launch',
        releaseNotes: 'echo It happened'
      }
    };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve('');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      return original(...args);
    });

    await runTasks(github);

    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(
      releaseUrl,
      'https://custom.example.org/user/repo/releases/new?tag=2.0.2&title=The+Launch&body=It+happened&prerelease=false'
    );
  });

  test.skip('should truncate long body', async t => {
    const releaseNotes = 'a'.repeat(125001);
    const body = 'a'.repeat(124000) + '...';
    const options = {
      git,
      github: {
        pushRepo,
        tokenRef,
        release: true,
        releaseName: 'Release ${tagName}',
        releaseNotes: 'echo ' + releaseNotes
      }
    };
    const github = await factory(GitHub, { options });

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve('');
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      return original(...args);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);
    interceptCreate(api, { body: { tag_name: '2.0.2', name: 'Release 2.0.2', body } });

    await runTasks(github);

    const { isReleased, releaseUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://github.com/user/repo/releases/tag/2.0.2');
  });

  test('should generate search queries correctly', () => {
    const generateCommit = () => Math.random().toString(36).substring(2, 9);
    const base = 'repo:owner/repo+type:pr+is:merged';
    const commits = Array.from({ length: 5 }, generateCommit);
    const separator = '+';

    const result = getSearchQueries(base, commits, separator);

    // Test case 1: Check if all commits are included in the search queries
    const allCommitsIncluded = commits.every(commit => result.some(query => query.includes(commit)));
    assert(allCommitsIncluded, 'All commits should be included in the search queries');

    assert.equal(
      commits.every(commit => result.some(query => query.includes(commit))),
      true
    );

    // Test case 2: Check if the function respects the 256 character limit
    const manyCommits = Array.from({ length: 100 }, generateCommit);
    const longResult = getSearchQueries(base, manyCommits, separator);
    assert(longResult.length > 1, 'Many commits should be split into multiple queries');
    assert(
      longResult.every(query => encodeURIComponent(query).length <= 256),
      'Each query should not exceed 256 characters after encoding'
    );
  });

  test('should not comment on the same pull request more than once', async t => {
    const options = {
      // The shared `git` constant sets changelog to '', which makes getChangelog()
      // return before ever running the log command - this test needs a real
      // changelog to reach commentOnResolvedItems, so it restores the default template.
      git: { changelog: 'git log --pretty=format:"* %s (%h)" ${from}...${to}' },
      github: {
        pushRepo,
        tokenRef,
        release: true,
        releaseName: 'Release ${tagName}',
        releaseNotes: 'echo Custom notes',
        comments: { submit: true }
      }
    };
    const github = await factory(GitHub, { options });

    // Enough commits that getSearchQueries splits them into more than one search
    // query - the situation in which a pull request whose commits span multiple
    // queries is returned, and therefore commented on, once per query.
    const commits = Array.from({ length: 24 }, (_, i) => String(1000000 + i));
    const changelog = commits.map(sha => `* Some commit (${sha})`).join('\n');
    const [firstQuery, secondQuery] = getSearchQueries('repo:user/repo+type:pr+is:merged', commits, '+');

    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (args[0] === 'git log --pretty=format:"* %s (%h)" ${from}...${to}') return Promise.resolve(changelog);
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      return original(...args);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);
    interceptCreate(api, {
      body: { tag_name: '2.0.2', name: 'Release 2.0.2', body: 'Custom notes', draft: false }
    });

    // Pull request #42's commits are spread across both batches, so both searches
    // return it. The `+` separator is decoded back to a space by URLSearchParams,
    // so the matcher has to expect that form rather than the literal query text.
    api.get(
      { url: '/search/issues', query: { q: firstQuery.replace(/\+/g, ' '), advanced_search: 'true' } },
      { status: 200, body: { items: [{ number: 42 }, { number: 43 }] } }
    );
    api.get(
      { url: '/search/issues', query: { q: secondQuery.replace(/\+/g, ' '), advanced_search: 'true' } },
      { status: 200, body: { items: [{ number: 42 }] } }
    );

    // Each mentoss route is consumed on its first match, so a route only meant
    // to be hit once cannot observe a second, buggy request - it would just
    // silently fail to match instead of proving the duplicate happened. Register
    // more copies than any single pull request could plausibly need, so every
    // real request the code makes succeeds and is counted.
    const commented = [];
    for (let i = 0; i < 5; i++) {
      api.post('/repos/user/repo/issues/42/comments', () => {
        commented.push(42);
        return { status: 201, body: {} };
      });
      api.post('/repos/user/repo/issues/43/comments', () => {
        commented.push(43);
        return { status: 201, body: {} };
      });
    }

    await runTasks(github);

    assert.deepEqual(
      commented.sort(),
      [42, 43],
      'each pull request should be commented on exactly once, however many search queries returned it'
    );
  });

  describe('issues closed by merged pull requests', () => {
    const setupComments = async (t, changelog, options = {}) => {
      const comments = { submit: true, issue: 'Fixed in ${version}', pr: 'Included in ${version}' };
      const github = await factory(GitHub, { options: { github: { tokenRef, comments }, ...options } });
      github.setContext({ repo: { host, owner: 'user', project: 'repo' }, version: '6.56.0' });
      github.config.setContext({ changelog });
      const items = [{ number: 2574, node_id: 'PR_2574', body: 'Closes #2573' }];
      t.mock.method(github.client.search, 'issuesAndPullRequests', async () => ({ data: { items } }));
      const comment = t.mock.method(github.client.issues, 'createComment', async () => {});
      return { github, comment };
    };

    const repository = { id: 'repo' };
    const issue = {
      number: 2573,
      repository,
      closed: true,
      timelineItems: { nodes: [{ closer: { id: 'PR_2574' } }] }
    };
    const linkedIssues = (nodes, endCursor = null) => ({
      id: 'PR_2574',
      repository,
      closingIssuesReferences: { nodes, pageInfo: { hasNextPage: Boolean(endCursor), endCursor } }
    });

    test('should comment only on issues the PR closed in this repository', async t => {
      const { github, comment } = await setupComments(t, '* Add Nx production entries (#2574) (b6a9184)');
      const nodes = [
        issue,
        { ...issue, number: 2, closed: false },
        { ...issue, number: 3, repository: { id: 'other' } },
        { ...issue, number: 4, timelineItems: { nodes: [{ closer: { id: 'PR_5' } }] } },
        { ...issue, number: 6, timelineItems: { nodes: [{ closer: null }] } },
        { ...issue, number: 7, timelineItems: { nodes: null } }
      ];
      api.post('/graphql', { status: 200, body: { data: { nodes: [linkedIssues(nodes)] } } });

      await github.commentOnResolvedItems();

      assert.deepEqual(
        comment.mock.calls.map(call => call.arguments[0]),
        [
          { owner: 'user', repo: 'repo', issue_number: 2573, body: 'Fixed in 6.56.0' },
          { owner: 'user', repo: 'repo', issue_number: 2574, body: 'Included in 6.56.0' }
        ]
      );
    });

    test('should preview linked issues across pages and changelog entries only once', async t => {
      const { github, comment } = await setupComments(t, '* Fixes #2573 (b6a9184)', { 'dry-run': true });
      const pages = [linkedIssues([issue], 'next'), linkedIssues([{ ...issue, number: 7 }])];
      const query = t.mock.method(github.client, 'graphql', async () => ({ nodes: [pages.shift()] }));

      await github.commentOnResolvedItems();

      assert.deepEqual(
        query.mock.calls.map(call => call.arguments[1]),
        [
          { ids: ['PR_2574'], after: undefined },
          { ids: ['PR_2574'], after: 'next' }
        ]
      );
      assert.deepEqual(
        github.log.exec.mock.calls.map(call => call.arguments[0]),
        [
          'octokit issues.createComment (https://github.com/user/repo/issues/2573)',
          'octokit issues.createComment (https://github.com/user/repo/issues/7)',
          'octokit issues.createComment (https://github.com/user/repo/pull/2574)'
        ]
      );
      assert.equal(comment.mock.callCount(), 0);
    });

    test('should keep changelog and PR comments if the linked issue lookup fails', async t => {
      const { github, comment } = await setupComments(t, '* Fixes #8 (b6a9184)');
      const data = { nodes: [linkedIssues(null)] };
      api.post('/graphql', { status: 200, body: { data, errors: [{ message: 'Forbidden' }] } });

      await github.commentOnResolvedItems();

      assert.equal(github.log.warn.mock.callCount(), 1);
      assert.deepEqual(
        comment.mock.calls.map(call => call.arguments[0].issue_number),
        [8, 2574]
      );
    });
  });

  test('should ignore resolved issue references in HTML comments', () => {
    const issues = getResolvedIssuesFromChangelog(
      'github.com',
      'release-it',
      'release-it',
      'fixes #1 <!-- fixes #2 -->'
    );
    assert.deepEqual(issues, [{ type: 'issue', number: 1 }]);
  });

  test('should resolve an issue referenced by multiple changelog entries only once', () => {
    const issues = getResolvedIssuesFromChangelog(
      'github.com',
      'release-it',
      'release-it',
      '* fix crash, fixes #1 (abc1234)\n* more fixes, fixes #1, closes #2 (def5678)'
    );
    assert.deepEqual(issues, [
      { type: 'issue', number: 1 },
      { type: 'issue', number: 2 }
    ]);
  });

  test('should create auto-generated discussion', async t => {
    const options = {
      git,
      github: {
        pushRepo,
        tokenRef,
        release: true,
        releaseName: 'Release ${tagName}',
        autoGenerate: false,
        discussionCategoryName: 'Announcement'
      }
    };
    const github = await factory(GitHub, { options });
    const original = github.shell.exec.bind(github.shell);
    t.mock.method(github.shell, 'exec', (...args) => {
      if (toCommand(args[0]) === 'git describe --tags --match=* --abbrev=0') return Promise.resolve('2.0.1');
      return original(...args);
    });

    interceptAuthentication(api);
    interceptCollaborator(api);
    interceptCreate(api, {
      body: {
        tag_name: '2.0.2',
        name: 'Release 2.0.2',
        generate_release_notes: false,
        body: '',
        discussion_category_name: 'Announcement'
      }
    });

    await runTasks(github);

    const { isReleased, releaseUrl, discussionUrl } = github.getContext();
    assert(isReleased);
    assert.equal(releaseUrl, 'https://github.com/user/repo/releases/tag/2.0.2');
    assert.equal(discussionUrl, 'https://github.com/user/repo/discussions/1');
  });
});
