import releaseIt = require('release-it');

async function main() {
  const output = await releaseIt.default({ increment: 'minor' });
  const version: string | null | undefined = output.version;
  console.log(version, releaseIt.Plugin);
}

main();
