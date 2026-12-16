import path from 'node:path';
import { isGreaterThan, isNotEqual } from 'verkit';
import urlJoin from 'url-join';
import Plugin from '../Plugin.js';
import { hasAccess, rejectAfter, parseVersion, readJSON, e, fixArgs, getNpmEnv } from '../../util.js';
import prompts from './prompts.js';

const docs = 'https://git.io/release-it-npm';

const getOptions = () => ({ write: false, env: getNpmEnv() });

const MANIFEST_PATH = './package.json';
const DEFAULT_TAG = 'latest';
const DEFAULT_TAG_PRERELEASE = 'next';
const NPM_BASE_URL = 'https://www.npmjs.com';
const NPM_PUBLIC_PATH = '/package';
const DEFAULT_TIMEOUT = 10;

class npm extends Plugin {
  static isEnabled(options) {
    return hasAccess(MANIFEST_PATH) && options !== false;
  }

  constructor(...args) {
    super(...args);
    this.registerPrompts(prompts);
  }

  async init() {
    const { name, version: latestVersion, private: isPrivate, publishConfig } = readJSON(path.resolve(MANIFEST_PATH));
    this.setContext({ name, latestVersion, private: isPrivate, publishConfig });
    this.config.setContext({ npm: { name } });

    const { publish, skipChecks } = this.options;

    const timeout = Number(this.options.timeout ?? DEFAULT_TIMEOUT) * 1000;

    if (publish === false || isPrivate) return;

    if (skipChecks) return;

    let authenticationError;
    const validations = Promise.all([
      this.isRegistryUp(),
      this.isAuthenticated().catch(err => {
        authenticationError = err;
        return false;
      }),
      this.getLatestRegistryVersion()
    ]);

    await Promise.race([validations, rejectAfter(timeout, e(`Timed out after ${timeout}ms.`, docs))]);

    let [isRegistryUp, isAuthenticated, latestVersionInRegistry] = await validations;

    if (!isRegistryUp) {
      throw e(`Unable to reach npm registry (timed out after ${timeout}ms).`, docs);
    }

    if (!isAuthenticated) {
      let authenticated = false;
      const canLogin =
        !this.config.isCI &&
        !this.config.isDryRun &&
        process.stdin.isTTY &&
        /code (ENEEDAUTH|E401)\b/.test(authenticationError);

      if (canLogin) {
        await this.login();
        [authenticated, latestVersionInRegistry] = await Promise.race([
          Promise.all([this.isAuthenticated().catch(() => false), this.getLatestRegistryVersion()]),
          rejectAfter(timeout, e(`Timed out after ${timeout}ms.`, docs))
        ]);
      }

      if (!authenticated) throw e('Not authenticated with npm. Please `npm login` and try again.', docs);
    }

    if (!(await this.isCollaborator())) {
      const { username } = this.getContext();
      throw e(`User ${username} is not a collaborator for ${name}.`, docs);
    }

    if (!latestVersionInRegistry) {
      this.log.warn('No version found in npm registry. Assuming new package.');
    } else if (isNotEqual(latestVersion, latestVersionInRegistry)) {
      this.log.warn(
        `Latest version in registry (${latestVersionInRegistry}) does not match package.json (${latestVersion}).`
      );
    }
  }

  getName() {
    return this.getContext('name');
  }

  getLatestVersion() {
    return this.options.ignoreVersion ? null : this.getContext('latestVersion');
  }

  async bump(version) {
    const tag = this.options.tag || (await this.resolveTag(version));
    this.setContext({ version, tag });

    if (!this.config.isIncrement) return false;

    const { versionArgs, allowSameVersion } = this.options;
    const args = [
      version,
      '--no-git-tag-version',
      '--workspaces=false',
      allowSameVersion && '--allow-same-version',
      ...fixArgs(versionArgs)
    ];
    const task = () => this.exec(`npm version ${args.filter(Boolean).join(' ')}`, { options: { env: getNpmEnv() } });
    return this.spinner.show({ task, label: 'npm version' });
  }

  release() {
    if (this.options.publish === false) return false;
    if (this.getContext('private')) return false;
    const { stage } = this.options;
    const publish = () => this.publish({ otpCallback });
    const otpCallback =
      stage || (this.config.isCI && !this.config.isPromptOnlyVersion)
        ? null
        : task => this.step({ prompt: 'otp', task });
    return this.step({ task: publish, label: stage ? 'npm stage publish' : 'npm publish', prompt: 'publish' });
  }

  isRegistryUp() {
    const registry = this.getRegistry();
    const registryArg = registry ? ` --registry ${registry}` : '';
    return this.exec(`npm ping${registryArg}`, { options: getOptions() }).then(
      () => true,
      err => {
        if (/code E40[04]|404.*(ping not found|No content for path)/.test(err)) {
          this.log.warn('Ignoring response from unsupported `npm ping` command.');
          return true;
        }
        return false;
      }
    );
  }

  isAuthenticated() {
    const registry = this.getRegistry();
    const registryArg = registry ? ` --registry ${registry}` : '';
    return this.exec(`npm whoami${registryArg}`, { options: { ...getOptions(), cache: false } }).then(
      output => {
        const username = output ? output.trim() : null;
        this.setContext({ username });
        return true;
      },
      err => {
        this.debug(err);
        if (/code E40[04]/.test(err)) {
          this.log.warn('Ignoring response from unsupported `npm whoami` command.');
          return true;
        }
        throw err;
      }
    );
  }

  login() {
    const registry = this.getRegistry();
    const args = registry ? ['--registry', registry] : [];
    return this.exec(['npm', 'login', ...args], {
      options: { ...getOptions(), write: true, interactive: true, cache: false }
    });
  }

  async isCollaborator() {
    const registry = this.getRegistry();
    const registryArg = registry ? ` --registry ${registry}` : '';
    const name = this.getName();
    const { username } = this.getContext();
    if (username === undefined) return true;
    if (username === null) return false;

    try {
      let npmVersion = await this.exec('npm --version', { options: getOptions() });

      let accessCommand;
      if (isGreaterThan(npmVersion, '9.0.0')) {
        accessCommand = 'npm access list collaborators --json';
      } else {
        accessCommand = 'npm access ls-collaborators';
      }

      const output = await this.exec(`${accessCommand} ${name}${registryArg}`, { options: getOptions() });

      try {
        const collaborators = JSON.parse(output);
        const permissions = collaborators[username];
        return permissions && permissions.includes('write');
      } catch (err) {
        this.debug(err);
        return false;
      }
    } catch (err) {
      this.debug(err);
      if (/code E400/.test(err)) {
        this.log.warn('Ignoring response from unsupported `npm access` command.');
      } else {
        this.log.warn(`Unable to verify if user ${username} is a collaborator for ${name}.`);
      }
      return true;
    }
  }

  async getLatestRegistryVersion() {
    const registry = this.getRegistry();
    const registryArg = registry ? ` --registry ${registry}` : '';
    const name = this.getName();
    const latestVersion = this.getLatestVersion();
    const tag = await this.resolveTag(latestVersion);
    return this.exec(`npm show ${name}@${tag} version${registryArg}`, { options: getOptions() }).catch(() => null);
  }

  getRegistryDistTags() {
    return this.exec(`npm view ${this.getName()} dist-tags --json`, { options: getOptions() }).then(
      output => {
        try {
          return JSON.parse(output);
        } catch (err) {
          this.debug(err);
          return {};
        }
      },
      () => ({})
    );
  }

  async getRegistryPreReleaseTags() {
    const tags = await this.getRegistryDistTags();
    return Object.keys(tags).filter(tag => tag !== DEFAULT_TAG);
  }

  getPackageUrl() {
    const baseUrl = this.getRegistry() || NPM_BASE_URL;
    const publicPath = this.getPublicPath() || NPM_PUBLIC_PATH;
    return urlJoin(baseUrl, publicPath, this.getName());
  }

  getStagedPackagesUrl() {
    const username = this.getContext('username');
    return username ? `https://www.npmjs.com/settings/${username}/staged-packages` : 'https://www.npmjs.com';
  }

  logWouldStage() {
    this.log.log(`📦 Would stage (dry-run). Approve at ${this.getStagedPackagesUrl()} after a real run.`);
  }

  getRegistry() {
    const { publishConfig } = this.getContext();
    const registries = publishConfig
      ? publishConfig.registry
        ? [publishConfig.registry]
        : Object.keys(publishConfig)
            .filter(key => key.endsWith('registry'))
            .map(key => publishConfig[key])
      : [];
    return registries[0];
  }

  getPublicPath() {
    const { publishConfig } = this.getContext();
    return (publishConfig && publishConfig.publicPath) ?? '';
  }

  async guessPreReleaseTag() {
    const distTags = await this.getRegistryDistTags();
    const latestVersion = this.getLatestVersion();
    const match = Object.entries(distTags).find(([tag, version]) => tag !== DEFAULT_TAG && version === latestVersion);
    if (match) return match[0];

    const [tag] = Object.keys(distTags).filter(tag => tag !== DEFAULT_TAG);
    if (tag) return tag;

    this.log.warn(`Unable to get pre-release tag(s) from npm registry. Using "${DEFAULT_TAG_PRERELEASE}".`);
    return DEFAULT_TAG_PRERELEASE;
  }

  async resolveTag(version) {
    const { tag } = this.options;
    const { isPreRelease, preReleaseId } = parseVersion(version);
    if (!isPreRelease) {
      return DEFAULT_TAG;
    } else {
      return tag || preReleaseId || (await this.guessPreReleaseTag());
    }
  }

  async publish({ otp = this.options.otp, otpCallback } = {}) {
    const publishPackageManager = this.options.publishPackageManager || 'npm';
    const { publishPath = '.', publishArgs, stage } = this.options;
    const { private: isPrivate, tag = DEFAULT_TAG } = this.getContext();
    const otpArgs = otp && !stage ? ['--otp', otp] : [];
    const dryRunArg = this.config.isDryRun ? '--dry-run' : '';
    const registry = this.getRegistry();
    const registryArgs = registry ? ['--registry', registry] : [];
    if (isPrivate) {
      this.log.warn('Skip publish: package is private.');
      return false;
    }
    const args = [publishPath, '--tag', tag, ...otpArgs, dryRunArg, ...registryArgs, ...fixArgs(publishArgs)].filter(
      Boolean
    );
    const publishCommand = stage ? ['stage', 'publish'] : ['publish'];
    const isInteractive = !stage && (!this.config.isCI || Boolean(this.config.isPromptOnlyVersion));
    return this.exec([publishPackageManager, ...publishCommand, ...args], {
      options: { ...getOptions(), interactive: isInteractive }
    })
      .then(output => {
        if (stage) {
          if (this.config.isDryRun) {
            this.logWouldStage();
          } else {
            this.setContext({ isStaged: true });
            const id = output?.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
            const approve = `${publishPackageManager} stage approve${id ? ` ${id}` : ''}`;
            this.log.log(`📦 Staged. Approve with \`${approve}\`.`);
          }
        } else {
          this.setContext({ isReleased: true });
          this.config.setContext({ isReleased: true });
        }
      })
      .catch(err => {
        this.debug(err);
        if (this.config.isDryRun && /publish over the previously published version/.test(err)) {
          if (stage) this.logWouldStage();
          return Promise.resolve();
        }

        if (/one-time pass/.test(err)) {
          if (otp != null) {
            this.log.warn('The provided OTP is incorrect or has expired.');
          }
          if (otpCallback) {
            return otpCallback(otp => this.publish({ otp, otpCallback }));
          }
        }
        throw err;
      });
  }

  afterRelease() {
    const { isReleased, isStaged } = this.getContext();
    if (isReleased) {
      this.log.log(`🔗 ${this.getPackageUrl()}`);
    } else if (isStaged) {
      this.log.log(`🔗 ${this.getStagedPackagesUrl()}`);
    }
  }
}

export default npm;
