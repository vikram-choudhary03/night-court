import { pathToFileURL } from 'node:url';

/** Placeholder for `npm run court`; the real workflow arrives in P12. */
export function courtMain(args: readonly string[]): string {
  const fresh = args.includes('--new');
  return fresh
    ? 'night-court: starting a new run is not implemented yet (see PLAYBOOK P12).'
    : 'night-court: resuming the latest run is not implemented yet (see PLAYBOOK P12).';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(courtMain(process.argv.slice(2)));
}
