const { satisfies } = require('semver')
const { version } = require('../package.json').devEngines.runtime

if (!satisfies(process.versions.node, version)) {
  process.stderr.write(`Development requires Node.js ${version}. Found ${process.version}.\n`)
  process.exitCode = 1
}
