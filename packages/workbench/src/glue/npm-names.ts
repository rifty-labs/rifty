/**
 * npm 11.21.3's command and option names, as its `lib/utils/cmd-list.js` and `@npmcli/config`
 * definitions have them; `npm-route.parity.test.ts` compares them to the vendored npm.
 */
const words = (text: string): readonly string[] => text.trim().split(/\s+/);
const pairs = (text: string): Readonly<Record<string, string>> =>
  Object.fromEntries(words(text).map((entry) => entry.split('=') as [string, string]));

export const NPM_COMMANDS = words(`
  access adduser approve-scripts audit bugs cache ci completion config dedupe deny-scripts
  deprecate diff dist-tag docs doctor edit exec explain explore find-dupes fund get help
  help-search init install install-ci-test install-scripts install-test link ll login logout
  ls org outdated owner pack ping pkg prefix profile prune publish query rebuild repo restart
  root run sbom search set shrinkwrap stage star stars start stop team test token trust
  undeprecate uninstall unpublish unstar update version view whoami
`);
export const NPM_ALIASES = pairs(`
  author=owner home=docs issues=bugs info=view show=view find=search add=install
  unlink=uninstall remove=uninstall rm=uninstall r=uninstall un=uninstall rb=rebuild list=ls
  ln=link create=init i=install it=install-test cit=install-ci-test u=update up=update
  c=config s=search se=search tst=test t=test ddp=dedupe v=view run-script=run
  clean-install=ci clean-install-test=install-ci-test x=exec why=explain la=ll verison=version
  ic=ci innit=init in=install ins=install inst=install insta=install instal=install
  isnt=install isnta=install isntal=install isntall=install install-clean=ci isntall-clean=ci
  hlep=help dist-tags=dist-tag upgrade=update udpate=update rum=run sit=install-ci-test
  urn=run ogr=org add-user=adduser
`);
/** Options that take no value unless it is `true` or `false`. */
export const NPM_FLAGS = words(`
  all allow-same-version audit bin-links browser bypass-2fa color commit-hooks
  dangerously-allow-all-scripts description dev diff-ignore-all-space diff-name-only
  diff-no-prefix diff-text dry-run engine-strict expect-results force foreground-scripts
  format-package-lock fund git-tag-version global global-style if-present ignore-scripts
  include-staged include-workspace-root include-attestations init-private install-links json
  legacy-bundling legacy-peer-deps link long offline omit-lockfile-registry-resolved optional
  package-lock package-lock-only parseable allow-scripts-pending allow-scripts-pin
  prefer-dedupe prefer-offline prefer-online production progress provenance read-only
  rebuild-bundle save save-bundle save-dev save-exact save-optional save-peer save-prod
  packages-all shrinkwrap sign-git-commit sign-git-tag strict-peer-deps strict-allow-scripts
  strict-ssl timing unicode update-notifier usage version versions workspaces
  workspaces-update yes
`);
/** Options that take the next argument, unless it starts with a dash. */
export const NPM_TEXT_OPTIONS = words(`
  call diff-dst-prefix diff-src-prefix editor git heading init-author-email init-author-name
  init-license init-type init.author.email init.author.name init.license message
  pack-destination preid save-prefix scope searchexclude searchopts shell tag
  tag-version-prefix user-agent viewer
`);
/** Options that take the next argument, whatever it is. */
export const NPM_VALUE_OPTIONS = words(`
  _auth access allow-directory allow-file allow-git allow-remote allow-scripts also
  audit-level auth-type before ca cache cache-max cache-min cafile cert cidr cpu depth diff
  diff-unified expect-result-count expires fetch-retries fetch-retry-factor
  fetch-retry-maxtimeout fetch-retry-mintimeout fetch-timeout globalconfig https-proxy include
  init-author-url init-module init-version init.author.url init.module init.version
  install-strategy key libc local-address location lockfile-version loglevel logs-dir logs-max
  name maxsockets min-release-age min-release-age-exclude node-gyp node-options noproxy omit
  only orgs os otp package packages prefix provenance-file proxy registry
  replace-registry-host sbom-format sbom-type scopes packages-and-scopes-permission
  orgs-permission password token-description script-shell searchlimit searchstaleness umask
  userconfig which workspace
`);
/** Short name → the option it stands for, and its value after a colon. */
export const NPM_SHORTHANDS = pairs(`
  enjoy-by=before d=loglevel:info dd=loglevel:verbose ddd=loglevel:silly quiet=loglevel:warn
  q=loglevel:warn s=loglevel:silent silent=loglevel:silent verbose=loglevel:verbose
  desc=description help=usage local=no-global n=no-yes no=no-yes porcelain=parseable
  readonly=read-only reg=registry iwr=include-workspace-root ws=workspaces a=all c=call
  f=force g=global L=location l=long m=message p=parseable C=prefix S=save B=save-bundle
  D=save-dev E=save-exact O=save-optional P=save-prod ?=usage H=usage h=usage v=version
  w=workspace y=yes
`);
