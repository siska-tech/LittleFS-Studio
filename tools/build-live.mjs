import { readFile, writeFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'

for (const name of ['protocol', 'client', 'web-serial', 'mock']) {
  const source = await readFile(new URL(`../vendor/lduf/${name}.ts`, import.meta.url), 'utf8')
  const module = stripTypeScriptTypes(source).replaceAll(/"\.\/(protocol|client|web-serial|mock)\.ts"/g, '"./lduf-$1.mjs"')
  await writeFile(new URL(`../web/lduf-${name}.mjs`, import.meta.url), module)
}
