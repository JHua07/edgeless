export function openAuthChannel(onSignOut: () => void) {
  if (typeof BroadcastChannel !== 'function') return undefined

  const channel = new BroadcastChannel('edgeless-auth')
  channel.onmessage = event => {
    if (event.data === 'sign-out') onSignOut()
  }
  return {
    signOut: () => channel.postMessage('sign-out'),
    close: () => channel.close(),
  }
}
