import React, { useEffect, useState, useCallback } from 'react';
import './update-panel.css';
import {
  RefreshCw, CheckCircle2, Download, AlertCircle,
  ArrowDownToLine, Zap, Package, Calendar, Shield
} from 'lucide-react';

/*
  États possibles :
  idle | checking | up-to-date | available | progress | downloaded | error
*/
export default function UpdatePanel({ cartHasItems = false }) {
  const [state, setState] = useState('idle');
  const [info, setInfo] = useState(null);    // infos de version disponible
  const [progress, setProgress] = useState(null); // { percent, transferred, total, bytesPerSecond }
  const [error, setError] = useState('');
  const [currentVersion, setCurrentVersion] = useState('—');
  const [confirmInstall, setConfirmInstall] = useState(false);

  /* ── Lire la version actuelle ─────────────────────────────────────────── */
  useEffect(() => {
    window.pos?.appVersion?.().then(v => setCurrentVersion(v || '1.0.0'));
  }, []);

  /* ── Écouter les événements du main process ───────────────────────────── */
  useEffect(() => {
    const off = window.pos?.onUpdateStatus?.(({ status, data }) => {
      setState(status);
      if (status === 'available') setInfo(data);
      if (status === 'downloaded') setInfo(data);
      if (status === 'progress') setProgress(data);
      if (status === 'error') setError(data?.message || 'Erreur inconnue.');
      if (status === 'up-to-date') setInfo(data);
    });
    return () => off?.();
  }, []);

  const checkNow = useCallback(async () => {
    setState('checking');
    setError('');
    setInfo(null);
    setProgress(null);
    try {
      const result = await window.pos?.checkUpdate?.();
      if (result?.status === 'dev') {
        setState('up-to-date');
        setInfo({ version: currentVersion });
      } else if (result?.ok === false) {
        setState('error');
        setError(result.error || 'La vérification des mises à jour a échoué.');
      }
    } catch {
      setState('error');
      setError('La vérification des mises à jour a échoué. Réessaie plus tard.');
    }
  }, [currentVersion]);

  const installNow = useCallback(() => {
    if (cartHasItems) {
      setConfirmInstall(true);
      return;
    }
    window.pos?.installUpdate?.({ force: true });
  }, [cartHasItems]);

  const formatBytes = (bytes) => {
    if (!bytes) return '—';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return '';
    try { return new Date(dateStr).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }); }
    catch { return dateStr; }
  };

  /* ── Rendu de l'état ──────────────────────────────────────────────────── */
  const renderStatus = () => {
    switch (state) {
      case 'checking':
        return (
          <div className="update-status-card update-checking">
            <RefreshCw size={28} className="update-spin" />
            <div>
              <div className="update-status-title">Recherche en cours…</div>
              <div className="update-status-sub">Connexion au serveur de mises à jour</div>
            </div>
          </div>
        );

      case 'up-to-date':
        return (
          <div className="update-status-card update-ok">
            <CheckCircle2 size={28} />
            <div>
              <div className="update-status-title">Votre logiciel est à jour</div>
              <div className="update-status-sub">Version {info?.version || currentVersion} — dernière version disponible</div>
            </div>
          </div>
        );

      case 'available':
        return (
          <div className="update-status-card update-available">
            <Download size={28} />
            <div className="update-available-content">
              <div className="update-status-title">
                Nouvelle version disponible
                <span className="update-version-badge">v{info?.version}</span>
              </div>
              <div className="update-status-sub">
                {info?.releaseDate && <><Calendar size={12}/> {formatDate(info.releaseDate)} · </>}
                Téléchargement automatique en cours. L'installation attendra votre confirmation.
              </div>
              {info?.releaseNotes && (
                <div className="update-release-notes">
                  <strong>Notes de version :</strong>
                  <div dangerouslySetInnerHTML={{__html: typeof info.releaseNotes === 'string' ? info.releaseNotes : ''}} />
                </div>
              )}
            </div>
          </div>
        );

      case 'progress':
        const pct = progress?.percent?.toFixed(0) || 0;
        return (
          <div className="update-status-card update-progress-card">
            <ArrowDownToLine size={28} className="update-bounce" />
            <div style={{ flex: 1 }}>
              <div className="update-status-title">Téléchargement en cours… {pct}%</div>
              <div className="update-progress-bar">
                <div className="update-progress-fill" style={{ width: `${pct}%` }} />
              </div>
              <div className="update-status-sub">
                {formatBytes(progress?.transferred)} / {formatBytes(progress?.total)}
                {progress?.bytesPerSecond > 0 && ` · ${formatBytes(progress.bytesPerSecond)}/s`}
              </div>
            </div>
          </div>
        );

      case 'downloaded':
        return (
          <div className="update-status-card update-downloaded">
            <Zap size={28} />
            <div>
              <div className="update-status-title">
                Mise à jour prête — v{info?.version}
              </div>
              <div className="update-status-sub">La mise à jour est téléchargée. Cliquez sur Installer quand vous êtes prêt.</div>
              <div className="update-actions">
                {confirmInstall && cartHasItems ? (
                  <div className="update-confirm-box">
                    <AlertCircle size={16} />
                    <span>Une vente est en cours. Installer quand même ?</span>
                    <button className="update-btn update-btn-danger" onClick={() => { setConfirmInstall(false); window.pos?.installUpdate?.({ force: true }); }}>
                      Installer maintenant
                    </button>
                    <button className="update-btn update-btn-ghost" onClick={() => setConfirmInstall(false)}>Annuler</button>
                  </div>
                ) : (
                  <button className="update-btn update-btn-primary" onClick={installNow}>
                    <Zap size={15}/> Installer la mise à jour
                  </button>
                )}
              </div>
            </div>
          </div>
        );

      case 'error':
        return (
          <div className="update-status-card update-error">
            <AlertCircle size={28} />
            <div>
              <div className="update-status-title">Erreur de mise à jour</div>
              <div className="update-status-sub">{error}</div>
              <button className="update-btn update-btn-ghost" style={{ marginTop: '10px' }} onClick={checkNow}>
                <RefreshCw size={14}/> Réessayer
              </button>
            </div>
          </div>
        );

      default: // idle
        return (
          <div className="update-status-card update-idle">
            <Package size={28} />
            <div>
              <div className="update-status-title">Prêt à vérifier</div>
              <div className="update-status-sub">Cliquez sur le bouton ci-dessous pour rechercher une nouvelle version.</div>
            </div>
          </div>
        );
    }
  };

  return (
    <div className="update-panel">
      {/* En-tête */}
      <div className="update-panel-header">
        <div className="update-panel-icon"><Shield size={22}/></div>
        <div>
          <div className="update-panel-title">Mises à jour automatiques</div>
          <div className="update-panel-sub">Les mises à jour sont vérifiées automatiquement toutes les 4 heures.</div>
        </div>
      </div>

      {/* Version actuelle */}
      <div className="update-version-row">
        <div className="update-version-item">
          <span className="update-version-label">Version installée</span>
          <span className="update-version-value">v{currentVersion}</span>
        </div>
        {(state === 'available' || state === 'downloaded') && info?.version && (
          <div className="update-version-item">
            <span className="update-version-label">Nouvelle version</span>
            <span className="update-version-value update-version-new">v{info.version}</span>
          </div>
        )}
      </div>

      {/* Carte de statut */}
      {renderStatus()}

      {/* Bouton vérifier */}
      {!['checking', 'progress', 'downloaded'].includes(state) && (
        <button
          className="update-btn update-btn-primary update-btn-full"
          onClick={checkNow}
          disabled={state === 'checking'}
        >
          <RefreshCw size={16}/> Vérifier les mises à jour
        </button>
      )}

      {/* Note de sécurité */}
      <div className="update-note">
        <Shield size={13}/>
        <span>Les données de la boutique ne sont jamais affectées par les mises à jour. Votre base de données reste intacte.</span>
      </div>
    </div>
  );
}
