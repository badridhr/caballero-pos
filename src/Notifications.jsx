import React, { useEffect, useState } from 'react';
import { AlertTriangle, Bell, Check, CheckCheck, Info, PackageCheck, Trash2, X } from 'lucide-react';

const STORAGE_KEY = 'caballero_notifications';
const CHANGE_EVENT = 'caballero:notifications-changed';
const DEDUPE_WINDOW_MS = 10 * 60 * 1000;
const MAX_NOTIFICATIONS = 100;

function safeUpdateErrorMessage(message) {
  const text = String(message || '');
  if (text.startsWith('Le dépôt GitHub des mises à jour est privé')) return text;
  if (text.startsWith('Impossible de joindre le service de mises à jour')) return text;
  if (/\b404\b/i.test(text) && /github\.com/i.test(text)) {
    return 'Le dépôt GitHub des mises à jour est privé ou ne contient aucune version publiée.';
  }
  return 'La vérification des mises à jour a échoué. Vérifie l’accès au dépôt GitHub puis réessaie.';
}

function readNotifications() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(saved) ? saved.map(item => {
      if (item?.key?.startsWith('update-error:')) {
        return { ...item, message: safeUpdateErrorMessage(item.message) };
      }
      return item;
    }) : [];
  } catch {
    return [];
  }
}

function saveNotifications(items) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch (error) {
    console.error('Impossible d’enregistrer les notifications :', error);
  }
}

function settingsTabFor(notification) {
  if (notification.settingsTab) return notification.settingsTab;

  const key = String(notification.key || '').toLowerCase();
  const title = String(notification.title || '').toLowerCase();
  if (key.startsWith('update-') || title.includes('mise à jour')) return 'updates';
  if (key.startsWith('cloud-') || title.includes('cloud') || title.includes('synchronisation')) return 'cloud';
  if (key.startsWith('backup-') || key.startsWith('restore-') || title.includes('sauvegarde') || title.includes('restauration')) return 'backup';
  return 'general';
}

export function addNotification(notification) {
  const now = Date.now();
  const items = readNotifications();
  const duplicate = notification.key && items.find(item =>
    item.key === notification.key && now - item.createdAt < DEDUPE_WINDOW_MS
  );
  if (duplicate) return duplicate.id;

  const next = [{
    id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
    type: notification.type || 'info',
    section: notification.section || 'settings',
    settingsTab: (notification.section || 'settings') === 'settings' ? settingsTabFor(notification) : null,
    title: notification.title || 'Information',
    message: notification.key?.startsWith('update-error:')
      ? safeUpdateErrorMessage(notification.message)
      : notification.message || '',
    createdAt: now,
    read: false,
    key: notification.key || null
  }, ...items].slice(0, MAX_NOTIFICATIONS);

  saveNotifications(next);
  return next[0].id;
}

function updateNotifications(updater) {
  saveNotifications(updater(readNotifications()));
}

export function markNotificationRead(id) {
  updateNotifications(items => items.map(item => item.id === id ? { ...item, read: true } : item));
}

export function markSectionNotificationsRead(section, settingsTab) {
  updateNotifications(items => items.map(item =>
    item.section === section && (!settingsTab || settingsTabFor(item) === settingsTab)
      ? { ...item, read: true }
      : item
  ));
}

export function markAllNotificationsRead() {
  updateNotifications(items => items.map(item => ({ ...item, read: true })));
}

export function resolveNotification(key, resolution) {
  updateNotifications(items => items.map(item => item.key === key ? {
    ...item,
    type: resolution.type || 'success',
    title: resolution.title || item.title,
    message: resolution.message || item.message,
    read: true,
    resolvedAt: Date.now()
  } : item));
}

export function clearNotifications() {
  saveNotifications([]);
}

function useNotificationItems() {
  const [items, setItems] = useState(readNotifications);
  useEffect(() => {
    const refresh = () => setItems(readNotifications());
    window.addEventListener(CHANGE_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(CHANGE_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  return items;
}

function statusIcon(type) {
  if (type === 'error' || type === 'warning') return <AlertTriangle size={15} />;
  if (type === 'success') return <Check size={15} />;
  if (type === 'stock') return <PackageCheck size={15} />;
  return <Info size={15} />;
}

function formatTime(timestamp) {
  return new Intl.DateTimeFormat('fr-DZ', { dateStyle: 'short', timeStyle: 'short' }).format(timestamp);
}

export function NotificationBadge({ section, settingsTab, active = false }) {
  const items = useNotificationItems();
  const unread = items.filter(item =>
    item.section === section &&
    (!settingsTab || settingsTabFor(item) === settingsTab) &&
    !item.read
  ).length;

  useEffect(() => {
    if (active && unread) markSectionNotificationsRead(section, settingsTab);
  }, [active, section, settingsTab, unread]);

  if (!unread) return null;
  return (
    <span className="navkey notificationBadge" aria-label={`${unread} notification(s) non lue(s)`}>
      {unread > 99 ? '99+' : unread}
    </span>
  );
}

export function NotificationCenter() {
  const items = useNotificationItems();
  const [open, setOpen] = useState(false);
  const unread = items.filter(item => !item.read).length;

  useEffect(() => {
    const removeUpdaterListener = window.pos?.onUpdateStatus?.(({ status, data }) => {
      const version = data?.version || 'inconnue';
      if (status === 'available') {
        addNotification({
          key: `update-available:${version}`,
          section: 'settings',
          settingsTab: 'updates',
          type: 'info',
          title: 'Nouvelle mise à jour disponible',
          message: `La version ${version} est en cours de téléchargement.`
        });
      } else if (status === 'downloaded') {
        addNotification({
          key: `update-downloaded:${version}`,
          section: 'settings',
          settingsTab: 'updates',
          type: 'success',
          title: 'Mise à jour prête à installer',
          message: `La version ${version} est téléchargée. Installez-la depuis Paramètres > Mises à jour.`
        });
      } else if (status === 'error') {
        addNotification({
          key: `update-error:${data?.message || 'unknown'}`,
          section: 'settings',
          settingsTab: 'updates',
          type: 'error',
          title: 'Problème de mise à jour',
          message: data?.message || 'La recherche de mise à jour a échoué.'
        });
      }
    });

    const handleNotification = notification => {
      if (notification?.action === 'resolve' && notification.key) {
        resolveNotification(notification.key, notification);
      } else {
        addNotification(notification || {});
      }
    };
    const onAppNotification = notification => handleNotification(notification);
    const onCustomNotification = event => handleNotification(event.detail || {});
    const removeAppListener = window.pos?.onAppNotification?.(onAppNotification);
    window.addEventListener('caballero:app-notification', onCustomNotification);
    window.pos?.invoke?.('cloudStatus').then(result => {
      if (result?.ok && result.data?.error) {
        addNotification({
          key: `cloud-error:${result.data.error}`,
          section: 'settings',
          settingsTab: 'cloud',
          type: 'error',
          title: 'Problème de synchronisation cloud',
          message: result.data.error
        });
      } else if (result?.ok && result.data?.pending > 0) {
        addNotification({
          key: 'cloud-pending',
          section: 'settings',
          settingsTab: 'cloud',
          type: 'warning',
          title: 'Synchronisation en attente',
          message: `${result.data.pending} changement(s) attendent une connexion au cloud.`
        });
      }
    }).catch(error => console.error('Impossible de vérifier le statut cloud :', error));

    return () => {
      removeUpdaterListener?.();
      removeAppListener?.();
      window.removeEventListener('caballero:app-notification', onCustomNotification);
    };
  }, []);

  return (
    <div className="notificationCenter">
      <button
        type="button"
        className="iconbtn notificationToggle"
        aria-label={unread ? `${unread} notification(s) non lue(s)` : 'Notifications'}
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
      >
        <Bell size={18} />
        {unread > 0 && <span className="notificationCount">{unread > 99 ? '99+' : unread}</span>}
      </button>

      {open && (
        <>
          <button className="notificationDismissLayer" aria-label="Fermer les notifications" onClick={() => setOpen(false)} />
          <section className="notificationPopover" aria-label="Centre de notifications">
            <header className="notificationPopoverHead">
              <div>
                <h3>Notifications</h3>
                <span>{unread ? `${unread} non lue(s)` : 'Tout est à jour'}</span>
              </div>
              <button type="button" className="iconbtn" aria-label="Fermer" onClick={() => setOpen(false)}>
                <X size={16} />
              </button>
            </header>

            {items.length ? (
              <>
                <div className="notificationList">
                  {items.slice(0, 12).map(item => (
                    <button
                      type="button"
                      key={item.id}
                      className={'notificationItem notification-' + item.type + (item.read ? ' isRead' : '')}
                      onClick={() => markNotificationRead(item.id)}
                    >
                      <span className="notificationItemIcon">{statusIcon(item.type)}</span>
                      <span className="notificationItemBody">
                        <b>{item.title}</b>
                        <span>{item.message}</span>
                        <small>{formatTime(item.createdAt)}</small>
                      </span>
                      {!item.read && <i className="notificationUnreadDot" />}
                    </button>
                  ))}
                </div>
                <footer className="notificationPopoverFoot">
                  <button type="button" disabled={!unread} onClick={markAllNotificationsRead}>
                    <CheckCheck size={14} /> Tout marquer lu
                  </button>
                  <button type="button" disabled={!items.length} onClick={clearNotifications}>
                    <Trash2 size={14} /> Effacer
                  </button>
                </footer>
              </>
            ) : (
              <div className="notificationEmpty">
                <Bell size={22} />
                <b>Aucune notification</b>
                <span>Les mises à jour et les problèmes importants apparaîtront ici.</span>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
