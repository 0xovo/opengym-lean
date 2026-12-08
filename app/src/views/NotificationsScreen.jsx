// Settings → Reminders → Notifications: the dedicated screen for rest-timer
// notification permission.
//
// Why this screen exists: the permission used to be asked for in exactly one
// place, the Push switch's toggle handler on the old Reminders card (and, in
// the server build, inside enablePush behind that same switch). Nothing else
// ever asked — useUI's rest path deliberately only reads the permission — so
// anyone who never found and flipped that switch was never prompted at all,
// and the rest alert silently never fired for them. This screen states the
// permission as it actually stands, asks from the tap (never on mount: a
// prompt with no tap behind it is refused or auto-denied by browsers), and
// proves the result with a test notification through the local layer.
import { useState } from 'react'
import { enablePush, disablePush } from '../lib/push.js'
import { restNotifyEnabled, setRestNotifyEnabled, showRestDoneNotification, closeRestDoneNotification } from '../lib/rest-notify.js'
import { firebaseEnabled } from '../lib/firebase-config.js'
import { t } from '../lib/i18n.js'
import { Section, Row, Switch, Button } from '../components/ui.jsx'

// The permission as the platform reports it right now, read live on every
// render of the screen: 'granted', 'denied', 'default' (not asked yet), or
// 'unsupported' where there is no Notification API at all (a plain browser
// tab on iOS, for one) — in that case there is nothing to ask for and no
// button is offered.
export const notificationPermission = () =>
  typeof Notification === 'undefined' ? 'unsupported' : Notification.permission

export const PERMISSION_LABEL = {
  granted: 'Allowed',
  denied: 'Blocked',
  default: 'Not asked yet',
}

export default function NotificationsScreen({ toast }) {
  const fb = firebaseEnabled
  // Read on mount, never requested on mount. The state only changes through
  // the Turn on tap below (or the user changing it in the browser/OS, which
  // a remount re-reads).
  const [perm, setPerm] = useState(notificationPermission)
  const [on, setOn] = useState(() => restNotifyEnabled() && notificationPermission() === 'granted')
  const [busy, setBusy] = useState(false)

  // The enable path the old PushCard switch used in the Firebase build: the
  // local layer's choice is persisted under its key, and the push subscribe
  // runs against the project's functions. The subscribe can only succeed in
  // the installed app with a signed-in account; any failure leaves the local
  // layer on, which is the designed fallback. In the other builds the same
  // subscribe is the server's Web Push registration; where there is no
  // server to hold it, it fails quietly and the local layer is what runs.
  const enable = async () => {
    setRestNotifyEnabled(true)
    await enablePush().catch(() => {})
    setOn(true)
    toast(t('Notifications on'))
  }

  // The one place permission is asked for, inside the tap as browsers
  // require. A denial is not an error: the screen re-reads the state and
  // shows the denied wording, which says where it can be undone.
  const turnOn = async () => {
    if (perm === 'unsupported' || busy) return
    setBusy(true)
    try {
      const p = await Notification.requestPermission()
      setPerm(p)
      if (p === 'granted') await enable()
    } catch { /* a platform that throws here leaves the state as it was */ }
    setBusy(false)
  }

  const turnOff = async () => {
    setBusy(true)
    try {
      setRestNotifyEnabled(false)
      closeRestDoneNotification()
      await disablePush().catch(() => {})
      setOn(false)
      toast(t('Notifications off'))
    } catch { /* the local choice is off either way */ }
    setBusy(false)
  }

  // The test always goes through the local layer (lib/rest-notify.js), the
  // same call a finished rest makes, so what pops up is the real alert. With
  // no permission there is nothing that could pop up, and the button says so
  // instead of failing silently.
  const test = async () => {
    if (perm !== 'granted') { toast(t('Turn on notifications first, then try the test again.')); return }
    const ok = await showRestDoneNotification(t('Rest’s over. Next set!'))
    toast(ok ? t('Test sent! Should pop up any second') : t('Test failed'))
  }

  if (perm === 'unsupported') {
    return (
      <Section title={t('Notifications')}>
        <Row icon="bellSlash" iconTint="var(--grey)" title={t('Notifications')}
          subtitle={t('This browser cannot show notifications, so rest alerts are not available here.')} />
      </Section>
    )
  }

  const subtitle = perm === 'granted'
    ? t('Rest alerts will show as notifications on this device.')
    : perm === 'denied'
      ? t('Notifications are blocked. Turn them on again in your browser or system settings.')
      : t('Your browser will ask when you turn notifications on.')

  return <>
    <Section title={t('Notifications')}
      footer={fb
        ? t('A rest alert shows on this device when a rest ends. A push is also booked for when the app is closed, when the server side is set up.')
        : t('A rest alert shows while the app is open or still running. If a rest ends while you are away, the alert shows when you come back.')}>
      <Row icon="bell" iconTint="var(--red)" title={t('Permission')} value={t(PERMISSION_LABEL[perm] || 'Not asked yet')} subtitle={subtitle} />
      {perm === 'granted' && (
        <Row icon="bell" iconTint="var(--red)" title={t('Notifications')} subtitle={t('Rest-timer alerts, sent as notifications.')}>
          <Switch checked={on} disabled={busy} onChange={v => (v ? enable() : turnOff())} />
        </Row>
      )}
    </Section>
    {perm !== 'granted' && (
      <div style={{ marginTop: -12, marginBottom: 14 }}>
        <Button variant="primary" icon="bell" disabled={busy} onClick={turnOn}>{t('Turn on notifications')}</Button>
      </div>
    )}
    <div style={{ marginBottom: 22 }}>
      <Button size="sm" icon="bell" onClick={test}>{t('Send test notification')}</Button>
    </div>
  </>
}
