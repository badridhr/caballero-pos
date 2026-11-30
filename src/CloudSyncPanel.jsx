import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Cloud, RefreshCw, X } from 'lucide-react';
import { addNotification } from './Notifications.jsx';

const call = async (action, data) => {
  const result = await window.pos.invoke(action, data);
  if (!result.ok) throw Error(result.error);
  return result.data;
};

function progressPercent(progress) {
  if (!progress) return 0;
  if (progress.phase === 'complete') return 100;
  if (progress.phase === 'upload') {
    return progress.total ? Math.round((progress.completed / progress.total) * 90) : 0;
  }
  if (progress.phase === 'products-fetch') return 91;
  if (progress.phase === 'products') {
    return 91 + (progress.total ? Math.round((progress.completed / progress.total) * 4) : 4);
  }
  if (progress.phase === 'categories-fetch') return 96;
  if (progress.phase === 'categories') {
    return 96 + (progress.total ? Math.round((progress.completed / progress.total) * 3) : 3);
  }
  return progress.percent || 0;
}

function formatDuration(seconds) {
  const value = Math.max(1, Math.ceil(seconds));
  const minutes = Math.floor(value / 60);
  const remainingSeconds = value % 60;
  return minutes ? `${minutes} min ${remainingSeconds} s` : `${remainingSeconds} s`;
}

function getPhaseLabel(phase) {
  switch (phase) {
    case 'upload': return 'Envoi des changements vers Supabase';
    case 'products-fetch': return 'Récupération des produits du cloud';
    case 'products': return 'Vérification des produits reçus';
    case 'categories-fetch': return 'Récupération des catégories du cloud';
    case 'categories': return 'Vérification des catégories reçues';
    case 'complete': return 'Synchronisation terminée';
    case 'error': return 'La synchronisation a échoué';
    default: return 'Connexion au cloud…';
  }
}

function getProgressDetail(progress) {
  if (!progress) return 'Préparation de la synchronisation…';
  if (progress.phase === 'upload') {
    return `${progress.completed || 0} / ${progress.total || 0} changement(s) envoyé(s)`;
  }
  if (progress.phase === 'products') {
    return `${progress.completed || 0} / ${progress.total || 0} produit(s) vérifié(s)`;
  }
  if (progress.phase === 'categories') {
    return `${progress.completed || 0} / ${progress.total || 0} catégorie(s) vérifiée(s)`;
  }
  if (progress.phase === 'complete') {
    return `${progress.pushed || 0} envoyé(s) · ${progress.pulled || 0} reçu(s) · ${progress.pending || 0} en attente`;
  }
  if (progress.phase === 'error') return progress.error;
  return 'Les données sont échangées avec Supabase…';
}

function getRemainingTime(progress, now) {
  if (!progress) return 'Calcul de l’estimation…';
  if (progress.phase === 'complete') return 'Terminé';
  if (progress.phase === 'error') return 'Interrompue';
  if (!['upload', 'products', 'categories'].includes(progress.phase)) return 'Finalisation…';
  if (!progress.total || progress.completed >= progress.total) return 'Finalisation…';
  if (progress.completed < 2) return 'Calcul de l’estimation…';
  const elapsed = Math.max(1, (now - progress.phaseStartedAt) / 1000);
  const estimate = (elapsed / progress.completed) * (progress.total - progress.completed);
  return `Environ ${formatDuration(estimate)}`;
}

export default function CloudSyncPanel({ refresh, notify }) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [progress, setProgress] = useState(null);
  const [now, setNow] = useState(Date.now());

  async function load() {
    try {
      const next = await call('cloudStatus');
      setStatus(next);
      if (next.online === false && next.pending > 0) {
        addNotification({
          key: 'cloud-pending',
          section: 'settings',
          settingsTab: 'cloud',
          type: 'warning',
          title: 'Mode hors ligne',
          message: `${next.pending} changement(s) sont enregistrés sur cet appareil et seront synchronisés au retour d’Internet.`
        });
      } else if (next.online !== false && next.error) {
        addNotification({
          key: `cloud-error:${next.error}`,
          section: 'settings',
          settingsTab: 'cloud',
          type: 'error',
          title: 'Problème de synchronisation cloud',
          message: next.error
        });
      } else if (next.pending > 0) {
        addNotification({
          key: 'cloud-pending',
          section: 'settings',
          settingsTab: 'cloud',
          type: 'warning',
          title: 'Synchronisation en attente',
          message: `${next.pending} changement(s) attendent une connexion au cloud.`
        });
      }
    } catch (error) {
      setStatus({ connected: false, error: error.message, pending: 0 });
      addNotification({
        key: `cloud-status-error:${error.message}`,
        section: 'settings',
        settingsTab: 'cloud',
        type: 'error',
        title: 'Impossible de vérifier le cloud',
        message: error.message
      });
    }
  }

  useEffect(() => {
    load();
    const offProgress = window.pos.onCloudSyncProgress?.(setProgress);
    const offNetwork = window.pos.onNetworkStatus?.(() => load());
    return () => {
      offProgress?.();
      offNetwork?.();
    };
  }, []);

  useEffect(() => {
    if (!busy) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  async function sync() {
    setBusy(true);
    setSyncOpen(true);
    setNow(Date.now());
    setProgress({
      phase: 'starting',
      completed: 0,
      total: status?.pending || 0,
      phaseStartedAt: Date.now()
    });
    try {
      const result = await call('cloudSync');
      addNotification({
        key: `cloud-sync-success:${Date.now()}`,
        section: 'settings',
        settingsTab: 'cloud',
        type: 'success',
        title: 'Synchronisation terminée',
        message: `${result.pushed} changement(s) envoyé(s), ${result.pulled} reçu(s).`
      });
      setProgress({ phase: 'complete', ...result });
      notify(`Synchronisation terminée : ${result.pushed} envoyée(s), ${result.pulled} reçue(s).`);
      await load();
      refresh();
    } catch (error) {
      if (status?.online === false || /ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|network error|failed to fetch|fetcherror/i.test(error.message)) {
        setSyncOpen(false);
        setProgress(null);
        notify('Hors ligne : les données restent sur cet appareil et seront synchronisées au retour d’Internet.');
      } else {
        setProgress(current => ({
          ...current,
          phase: 'error',
          percent: progressPercent(current),
          error: error.message
        }));
        notify(error.message);
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  const percent = progressPercent(progress);
  const indeterminate = ['starting', 'products-fetch', 'categories-fetch'].includes(progress?.phase);

  return (
    <>
      <div className="panelhead">
        <div>
          <h3>Synchronisation Supabase</h3>
          <p>Sauvegarde cloud automatique : produits, photos, catégories, ventes, stock, paramètres et journal se synchronisent dès qu'internet est disponible.</p>
        </div>
        <div className={'cloudState ' + (status?.connected ? 'connected' : 'disconnected')}>
          {status?.connected ? <CheckCircle2 size={17} /> : <AlertTriangle size={17} />}
          <span>{status?.connected ? 'Connecté' : status?.online === false ? 'Hors ligne' : status?.online === true ? 'En ligne · sync en attente' : 'En attente'}</span>
        </div>
      </div>

      <div className="cloudCard">
        <Cloud size={24} />
        <div>
          <b>{status?.connected ? 'Cloud prêt' : status?.online === false ? 'Mode hors ligne' : status?.configured ? 'Connexion Supabase en attente' : 'Configuration Supabase nécessaire'}</b>
          <p>{status?.online === false
            ? 'La caisse reste utilisable hors ligne. Les changements sont enregistrés sur cet appareil puis envoyés à Supabase dès que la connexion revient.'
            : status?.error || (status?.configured
              ? 'Internet est disponible. La synchronisation reprendra automatiquement.'
              : 'Cette installation ne contient pas la configuration Supabase. Reconstruis l’installateur depuis le projet après avoir configuré .env.')}</p>
          <small>{status?.pending || 0} changement(s) en attente</small>
        </div>
      </div>

      <div className="actions cloudActions">
        <button className="primary" disabled={busy || status?.online !== true || !status?.connected} onClick={sync}>
          <RefreshCw size={16} className={busy ? 'spin' : ''} />
          {busy ? 'Synchronisation…' : 'Synchroniser maintenant'}
        </button>
        <button className="secondary" disabled={busy} onClick={load}>
          <RefreshCw size={15} /> Actualiser le statut
        </button>
      </div>

      <p className="cloudHelp">
        Hors ligne, la caisse reste accessible et garde les modifications sur cet appareil. Supabase les reçoit automatiquement au retour d’Internet. Pour la configuration initiale, applique les migrations du dossier <code>supabase/migrations</code> dans SQL Editor et active les connexions anonymes dans Auth. Aucune clé service_role n’est utilisée.
      </p>

      {syncOpen && progress && (
        <div className="cloudSyncBackdrop">
          <section className="cloudSyncDialog" role="dialog" aria-modal="true" aria-labelledby="cloudSyncTitle">
            <div className="cloudSyncDialogHead">
              <div className="cloudSyncDialogIcon">
                {progress.phase === 'error' ? <AlertTriangle size={21} /> : <Cloud size={21} />}
              </div>
              <div className="cloudSyncDialogHeading">
                <h3 id="cloudSyncTitle">Synchronisation Supabase</h3>
                <p>{getPhaseLabel(progress.phase)}</p>
              </div>
              <span className={'cloudSyncPercent ' + (progress.phase === 'error' ? 'error' : '')}>
                {progress.phase === 'error' ? 'Erreur' : `${percent}%`}
              </span>
            </div>

            <div
              className="cloudSyncProgressTrack"
              role="progressbar"
              aria-label="Progression de la synchronisation"
              aria-valuemin="0"
              aria-valuemax="100"
              aria-valuenow={percent}
            >
              <div
                className={'cloudSyncProgressFill' + (indeterminate ? ' indeterminate' : '') + (progress.phase === 'error' ? ' failed' : '')}
                style={indeterminate ? undefined : { width: `${percent}%` }}
              />
            </div>

            <div className="cloudSyncProgressDetail">{getProgressDetail(progress)}</div>

            {progress.phase === 'complete' ? (
              <div className="cloudSyncSuccess">
                <CheckCircle2 size={18} />
                <span>Vos données sont à jour dans le cloud.</span>
              </div>
            ) : progress.phase === 'error' ? (
              <div className="cloudSyncError">{progress.error}</div>
            ) : (
              <div className="cloudSyncStats">
                <div>
                  <span>Temps écoulé</span>
                  <b>{formatDuration((now - (progress.phaseStartedAt || now)) / 1000)}</b>
                </div>
                <div>
                  <span>Temps restant estimé</span>
                  <b>{getRemainingTime(progress, now)}</b>
                </div>
              </div>
            )}

            <div className="cloudSyncDialogFooter">
              <button className="secondary" disabled={busy} onClick={() => setSyncOpen(false)}>
                {busy ? 'Synchronisation en cours…' : 'Fermer'}
              </button>
            </div>
            {!busy && progress.phase !== 'error' && (
              <button className="cloudSyncClose" aria-label="Fermer" onClick={() => setSyncOpen(false)}>
                <X size={17} />
              </button>
            )}
          </section>
        </div>
      )}
    </>
  );
}
