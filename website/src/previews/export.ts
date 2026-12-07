import { buildCatalog, buildTenant, type Profile } from '../demo/tenant.ts';

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** The two files that go into tenants/<slug>/, named exactly as the build expects. */
export function exportConfig(profile: Profile) {
  download('tenant.json', JSON.stringify(buildTenant(profile), null, 2) + '\n');
  download('catalog.json', JSON.stringify(buildCatalog(profile), null, 2) + '\n');
}
