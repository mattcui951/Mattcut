const { signAsync } = require('@electron/osx-sign')

// electron-builder resolves the certificate to a fingerprint but its default
// signer substitutes the display name. Renewed certificates can share a name.
// Keep the selected fingerprint, entitlements and verification settings intact.
exports.sign = async (options) => {
  if (options.identity !== '-' && !/^[a-f0-9]{40}$/i.test(options.identity ?? '')) {
    throw Error('Mac signing requires a resolved Developer ID certificate fingerprint.')
  }
  await signAsync(options)
}
