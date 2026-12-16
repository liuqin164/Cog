#!/usr/bin/env bun
import { loadUpdateSettings, refreshUpdateCache } from '../install/VersionCheck.js';

async function main(): Promise<void> {
  const settings = loadUpdateSettings({});
  if (!settings.check) return;
  await refreshUpdateCache({});
}

main().catch(() => {
});
