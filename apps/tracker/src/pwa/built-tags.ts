/**
 * The build's files as the service worker knows them: four characters of each
 * file's content hash, in one string. The worker only asks "is this kept file
 * of my build?" (src/pwa/sw-template.js `isBuilt`), and 1,500 full names were
 * most of a file every visitor loads after every deploy. Two files may share
 * a tag: an old one is then kept until a later build, never a current one lost.
 */
export function builtTags(files: readonly string[]): string {
  return files
    .map((file) => {
      const hash = /-([\w-]{8})\.\w+$/.exec(file)?.[1]
      if (!hash) throw new Error(`service worker: ${file} has no content hash in its name`)
      return hash.slice(0, 4)
    })
    .join('')
}
