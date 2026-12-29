import release from 'release-it';

async function main() {
  const output = await release({ increment: 'minor' });
  const version: string | null | undefined = output.version;
  const latestVersion: string = output.latestVersion;
  console.log(version, latestVersion);
}

main();
