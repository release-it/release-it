import type { Config } from './config.js';
import type Plugin from './plugin.js';

interface ReleaseResult {
  name?: string;
  changelog?: string;
  latestVersion: string;
  version?: string | null;
}

/**
 * The shape returned by `require('release-it')`.
 *
 * release-it is an ES module, so requiring it returns the module namespace
 * object rather than the release function itself:
 *
 * ```js
 * const { default: release } = require('release-it');
 * await release({ increment: 'minor' });
 * ```
 */
declare const releaseIt: {
  /** Runs a release and resolves with the name, changelog, latest version and new version (`null` if there is none) */
  default: (options: Config, dependencies?: Record<string, unknown>) => Promise<ReleaseResult>;
  Plugin: typeof Plugin;
};

export = releaseIt;
