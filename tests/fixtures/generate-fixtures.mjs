import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const fixtureRoot = path.dirname(fileURLToPath(import.meta.url))
const manifestPath = path.join(fixtureRoot, 'manifest.json')

function fail(message) {
  console.error(message)
  process.exitCode = 1
}

async function readManifest() {
  return JSON.parse(await readFile(manifestPath, 'utf8'))
}

async function checkFixtures() {
  const manifest = await readManifest()
  const missing = []

  for (const fixture of manifest.fixtures) {
    try {
      await stat(path.join(fixtureRoot, fixture.path))
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw error
      }
      missing.push(fixture.path)
    }
  }

  if (missing.length > 0) {
    fail(
      [
        `Fixture check failed: ${missing.length} generated file(s) are missing.`,
        ...missing.map((fixturePath) => `- ${fixturePath}`),
        'Run "pnpm fixtures:generate" after implementing the deterministic generator.',
      ].join('\n'),
    )
    return
  }

  console.log(`Fixture check passed: ${manifest.fixtures.length} generated files are present.`)
}

const args = process.argv.slice(2)

if (args.length === 1 && args[0] === '--check') {
  await checkFixtures()
} else if (args.length === 0) {
  fail('Fixture generation is not implemented yet.')
} else {
  fail(`Usage: node ${path.relative(process.cwd(), fileURLToPath(import.meta.url))} [--check]`)
}
