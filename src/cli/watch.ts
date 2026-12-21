import { pathToFileURL } from 'node:url';

/** Placeholder for `npm run watch`; the live terminal view arrives in P7. */
export function watchMain(args: readonly string[]): string {
  const source = args.includes('--fixture') ? 'the fixture run' : 'the latest run';
  return `night-court watch: the live view of ${source} is not implemented yet (see PLAYBOOK P7).`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(watchMain(process.argv.slice(2)));
}
