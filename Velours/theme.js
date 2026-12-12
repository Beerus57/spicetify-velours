// Velours : accent de pochette, Jam, et vue plein écran avec paroles.
// Uniquement des écouteurs d'événements : aucun MutationObserver, aucune boucle
// d'images en JS ; les animations sont en CSS (transform/opacity, donc GPU) et
// la vue ne travaille que lorsqu'elle est ouverte.
(function () {
  // ---------- Fonctions pures (testées par outils/test-theme.mjs) ----------
  const outils = {
    // Dernière ligne commencée à `ms` (-1 avant la première). `debuts` est trié.
    indexLigne(debuts, ms) {
      let bas = 0, haut = debuts.length - 1, i = -1;
      while (bas <= haut) {
        const m = (bas + haut) >> 1;
        if (debuts[m] <= ms) { i = m; bas = m + 1; } else haut = m - 1;
      }
      return i;
    },
    // Durée de remplissage d'une ligne. Sans minutage par mot, on estime le débit
    // (~75 ms par caractère) pour que le remplissage finisse avec les mots et ne
    // s'étire pas sur le silence qui suit ; jamais plus de 92 % de l'écart.
    dureeLigne(debuts, i, fin, texte = '') {
      const suivant = i + 1 < debuts.length ? debuts[i + 1] : fin || debuts[i] + 4000;
      const ecart = suivant - debuts[i];
      const estime = texte ? Math.max(texte.length * 60, ecart * 0.4) : ecart;
      return Math.round(Math.max(400, Math.min(12000, ecart * 0.92, estime)));
    },
    // Réponse de color-lyrics -> { synchro, lignes: [{ debut, texte, pause }] } ou null.
    lignesDepuis(r) {
      const l = r?.lyrics;
      if (!Array.isArray(l?.lines) || !l.lines.length) return null;
      const lignes = l.lines
        .map(x => {
          const texte = String(x?.words ?? '').trim();
          return { debut: Number(x?.startTimeMs) || 0, texte, pause: !texte || texte === '♪' };
        })
        .sort((a, b) => a.debut - b.debut)
        // Musixmatch met des lignes vides pour de simples respirations : on ne garde
        // que les vraies pauses (3,5 s et plus), affichées en points.
        .filter((x, i, t) => !x.pause || (t[i + 1] ? t[i + 1].debut - x.debut >= 3500 : false));
      if (!lignes.length) return null;
      const synchro = l.syncType !== 'UNSYNCED';
      // Intro de 3,5 s et plus : des points se remplissent jusqu'à la première ligne.
      if (synchro && !lignes[0].pause && lignes[0].debut >= 3500) lignes.unshift({ debut: 0, texte: '', pause: true });
      return { synchro, lignes };
    },
    temps(ms) {
      const s = Math.max(0, Math.floor(ms / 1000));
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    },
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = outils;
    return;
  }

  (function velours() {
    const S = window.Spicetify;
    if (!S?.Player?.addEventListener || !S.CosmosAsync || !S.GraphQL?.Definitions?.fetchExtractedColors || !S.Platform?.SocialConnectAPI) {
      setTimeout(velours, 300);
      return;
    }
    const racine = document.documentElement;
    // Texts follow Spotify's language: French when Spotify is in French, US English otherwise.
    const LANGUE = String(S.Locale?.getLocale?.() || navigator.language || 'en').toLowerCase().startsWith('fr') ? 'fr-FR' : 'en-US';
    const TEXTES = {
      'en-US': {
        vue: 'Now playing', fermer: 'Close (Esc)', ecran: 'Full screen (F)', ecranQuitter: 'Exit full screen (F)',
        fond: 'Background: video or cover art (V)', explicite: 'Explicit',
        aimer: 'Save to Liked Songs', retirer: 'Remove from Liked Songs',
        aleatoire: 'Shuffle', prec: 'Previous', lire: 'Play', pause: 'Pause', suiv: 'Next', repeter: 'Repeat',
        muet: 'Mute', son: 'Unmute', volume: 'Volume', paroles: 'Lyrics (L)', file: 'Queue (Q)',
        aSuivre: 'Next up', fileVide: 'Your queue is empty.', ensuite: 'Up next',
        ecoutes: n => n + ' plays', bits: n => n + '-bit', vous: 'you',
        gererJam: 'Click to manage the Jam (invite link, end…)',
      },
      'fr-FR': {
        vue: 'En cours de lecture', fermer: 'Fermer (Échap)', ecran: 'Plein écran (F)', ecranQuitter: 'Quitter le plein écran (F)',
        fond: 'Fond : vidéo ou pochette (V)', explicite: 'Explicite',
        aimer: 'Ajouter aux titres likés', retirer: 'Retirer des titres likés',
        aleatoire: 'Lecture aléatoire', prec: 'Précédent', lire: 'Lecture', pause: 'Pause', suiv: 'Suivant', repeter: 'Répéter',
        muet: 'Couper le son', son: 'Rétablir le son', volume: 'Volume', paroles: 'Paroles (L)', file: "File d'attente (Q)",
        aSuivre: 'À suivre', fileVide: 'Rien à suivre pour le moment.', ensuite: 'Ensuite',
        ecoutes: n => n + ' d’écoutes', bits: n => n + ' bits', vous: 'vous',
        gererJam: 'Cliquer pour gérer le Jam (lien d’invitation, arrêter…)',
      },
    };
    const T = TEXTES[LANGUE];
    const meta = () => S.Player.data?.item?.metadata ?? {};
    const el = (tag, classe, parent) => {
      const e = document.createElement(tag);
      if (classe) e.className = classe;
      parent?.append(e);
      return e;
    };
    const borner = (map, max) => { if (map.size > max) map.delete(map.keys().next().value); };
    const urlCss = u => `url("${String(u).replace(/["\\]/g, '')}")`;
    const memo = {
      lire: (k, d) => { try { return localStorage.getItem('velours:' + k) ?? d; } catch { return d; } },
      ecrire: (k, v) => { try { localStorage.setItem('velours:' + k, v); } catch {} },
    };

    // ---------- Couleurs de la pochette ----------
    // Requête GraphQL de Spotify : Spicetify.colorExtractor renvoie null en 1.3.x.
    const couleurs = new Map(); // image -> { vive, sombre }
    async function couleur() {
      const image = meta().image_xlarge_url || meta().image_url;
      if (!image) return;
      let c = couleurs.get(image);
      if (!c) {
        try {
          const r = await S.GraphQL.Request(S.GraphQL.Definitions.fetchExtractedColors, { imageUris: [image] });
          const e = r?.data?.extractedColors?.[0];
          if (!e?.colorRaw?.hex || e.colorRaw.isFallback) return; // on garde les couleurs précédentes
          c = { vive: e.colorRaw.hex, sombre: e.colorDark?.hex || e.colorRaw.hex };
        } catch {
          return;
        }
        couleurs.set(image, c);
        borner(couleurs, 64);
      }
      // Titre changé pendant la requête : ne pas poser une couleur périmée.
      if ((meta().image_xlarge_url || meta().image_url) !== image) return;
      racine.style.setProperty('--vt-src', c.vive);
      racine.style.setProperty('--vt-sombre', c.sombre);
    }

    // ---------- Vue plein écran ----------
    // Icônes Phosphor (MIT, phosphoricons.com), viewBox 256.
    const ICONES = {
      video: "<path d=\"M216,36H40A20,20,0,0,0,20,56V200a20,20,0,0,0,20,20H216a20,20,0,0,0,20-20V56A20,20,0,0,0,216,36ZM44,100h72v56H44Zm96-24V60h24V76Zm-24,0H92V60h24Zm0,104v16H92V180Zm24,0h24v16H140Zm0-24V100h72v56Zm72-80H188V60h24ZM68,60V76H44V60ZM44,180H68v16H44Zm144,16V180h24v16Z\"/>",
      pochetteFond: "<path d=\"M144,96a16,16,0,1,1,16,16A16,16,0,0,1,144,96Zm92-40V200a20,20,0,0,1-20,20H40a20,20,0,0,1-20-20V56A20,20,0,0,1,40,36H216A20,20,0,0,1,236,56ZM44,60v79.72l33.86-33.86a20,20,0,0,1,28.28,0L147.31,147l17.18-17.17a20,20,0,0,1,28.28,0L212,149.09V60Zm0,136H162.34L92,125.66l-48,48Zm168,0V183l-33.37-33.37L164.28,164l32,32Z\"/>",
      lire: "<path d=\"M240,128a15.74,15.74,0,0,1-7.6,13.51L88.32,229.65a16,16,0,0,1-16.2.3A15.86,15.86,0,0,1,64,216.13V39.87a15.86,15.86,0,0,1,8.12-13.82,16,16,0,0,1,16.2.3L232.4,114.49A15.74,15.74,0,0,1,240,128Z\"/>",
      pause: "<path d=\"M216,48V208a16,16,0,0,1-16,16H160a16,16,0,0,1-16-16V48a16,16,0,0,1,16-16h40A16,16,0,0,1,216,48ZM96,32H56A16,16,0,0,0,40,48V208a16,16,0,0,0,16,16H96a16,16,0,0,0,16-16V48A16,16,0,0,0,96,32Z\"/>",
      prec: "<path d=\"M232,71.84V184.16a15.92,15.92,0,0,1-24.48,13.34L128,146.86v37.3a15.92,15.92,0,0,1-24.48,13.34L15.33,141.34a15.8,15.8,0,0,1,0-26.68L103.52,58.5A15.91,15.91,0,0,1,128,71.84v37.3L207.52,58.5A15.91,15.91,0,0,1,232,71.84Z\"/>",
      suiv: "<path d=\"M256,128a15.76,15.76,0,0,1-7.33,13.34L160.48,197.5A15.91,15.91,0,0,1,136,184.16v-37.3L56.48,197.5A15.91,15.91,0,0,1,32,184.16V71.84A15.91,15.91,0,0,1,56.48,58.5L136,109.14V71.84A15.91,15.91,0,0,1,160.48,58.5l88.19,56.16A15.76,15.76,0,0,1,256,128Z\"/>",
      coeur: "<path d=\"M178,40c-20.65,0-38.73,8.88-50,23.89C116.73,48.88,98.65,40,78,40a62.07,62.07,0,0,0-62,62c0,70,103.79,126.66,108.21,129a8,8,0,0,0,7.58,0C136.21,228.66,240,172,240,102A62.07,62.07,0,0,0,178,40ZM128,214.8C109.74,204.16,32,155.69,32,102A46.06,46.06,0,0,1,78,56c19.45,0,35.78,10.36,42.6,27a8,8,0,0,0,14.8,0c6.82-16.67,23.15-27,42.6-27a46.06,46.06,0,0,1,46,46C224,155.61,146.24,204.15,128,214.8Z\"/>",
      coeurPlein: "<path d=\"M240,102c0,70-103.79,126.66-108.21,129a8,8,0,0,1-7.58,0C119.79,228.66,16,172,16,102A62.07,62.07,0,0,1,78,40c20.65,0,38.73,8.88,50,23.89C139.27,48.88,157.35,40,178,40A62.07,62.07,0,0,1,240,102Z\"/>",
      aleatoire: "<path d=\"M240.49,175.51a12,12,0,0,1,0,17l-24,24a12,12,0,0,1-17-17L203,196h-2.09a76.17,76.17,0,0,1-61.85-31.83L97.38,105.78A52.1,52.1,0,0,0,55.06,84H32a12,12,0,0,1,0-24H55.06a76.17,76.17,0,0,1,61.85,31.83l41.71,58.39A52.1,52.1,0,0,0,200.94,172H203l-3.52-3.51a12,12,0,0,1,17-17Zm-95.62-72.62a12,12,0,0,0,16.93-1.13A52,52,0,0,1,200.94,84H203l-3.52,3.51a12,12,0,0,0,17,17l24-24a12,12,0,0,0,0-17l-24-24a12,12,0,0,0-17,17L203,60h-2.09a76,76,0,0,0-57.2,26A12,12,0,0,0,144.87,102.89Zm-33.74,50.22a12,12,0,0,0-16.93,1.13A52,52,0,0,1,55.06,172H32a12,12,0,0,0,0,24H55.06a76,76,0,0,0,57.2-26A12,12,0,0,0,111.13,153.11Z\"/>",
      repeter: "<path d=\"M20,128A76.08,76.08,0,0,1,96,52h99l-3.52-3.51a12,12,0,1,1,17-17l24,24a12,12,0,0,1,0,17l-24,24a12,12,0,0,1-17-17L195,76H96a52.06,52.06,0,0,0-52,52,12,12,0,0,1-24,0Zm204-12a12,12,0,0,0-12,12,52.06,52.06,0,0,1-52,52H61l3.52-3.51a12,12,0,1,0-17-17l-24,24a12,12,0,0,0,0,17l24,24a12,12,0,1,0,17-17L61,204h99a76.08,76.08,0,0,0,76-76A12,12,0,0,0,224,116Z\"/>",
      repeterUn: "<path d=\"M20,128A76.08,76.08,0,0,1,96,52h99l-3.52-3.51a12,12,0,1,1,17-17l24,24a12,12,0,0,1,0,17l-24,24a12,12,0,0,1-17-17L195,76H96a52.06,52.06,0,0,0-52,52,12,12,0,0,1-24,0Zm204-12a12,12,0,0,0-12,12,52.06,52.06,0,0,1-52,52H61l3.52-3.51a12,12,0,1,0-17-17l-24,24a12,12,0,0,0,0,17l24,24a12,12,0,1,0,17-17L61,204h99a76.08,76.08,0,0,0,76-76A12,12,0,0,0,224,116Zm-88,48a12,12,0,0,0,12-12V104a12,12,0,0,0-17.36-10.74l-16,8a12,12,0,0,0,9.36,22V152A12,12,0,0,0,136,164Z\"/>",
      file: "<path d=\"M28,64A12,12,0,0,1,40,52H216a12,12,0,0,1,0,24H40A12,12,0,0,1,28,64Zm104,52H40a12,12,0,0,0,0,24h92a12,12,0,0,0,0-24Zm0,64H40a12,12,0,0,0,0,24h92a12,12,0,0,0,0-24Zm120-20a12,12,0,0,1-5.64,10.18l-64,40A12,12,0,0,1,164,200V120a12,12,0,0,1,18.36-10.18l64,40A12,12,0,0,1,252,160Zm-34.64,0L188,141.65v36.7Z\"/>",
      paroles: "<path d=\"M116,72v88a48.05,48.05,0,0,1-48,48,8,8,0,0,1,0-16,32,32,0,0,0,32-32v-8H40a16,16,0,0,1-16-16V72A16,16,0,0,1,40,56h60A16,16,0,0,1,116,72ZM216,56H156a16,16,0,0,0-16,16v64a16,16,0,0,0,16,16h60v8a32,32,0,0,1-32,32,8,8,0,0,0,0,16,48.05,48.05,0,0,0,48-48V72A16,16,0,0,0,216,56Z\"/>",
      volHaut: "<path d=\"M168,32V224a8,8,0,0,1-12.91,6.31L85.25,176H40a16,16,0,0,1-16-16V96A16,16,0,0,1,40,80H85.25l69.84-54.31A8,8,0,0,1,168,32Zm32,64a8,8,0,0,0-8,8v48a8,8,0,0,0,16,0V104A8,8,0,0,0,200,96Zm32-16a8,8,0,0,0-8,8v80a8,8,0,0,0,16,0V88A8,8,0,0,0,232,80Z\"/>",
      volBas: "<path d=\"M168,32V224a8,8,0,0,1-12.91,6.31L85.25,176H40a16,16,0,0,1-16-16V96A16,16,0,0,1,40,80H85.25l69.84-54.31A8,8,0,0,1,168,32Zm32,64a8,8,0,0,0-8,8v48a8,8,0,0,0,16,0V104A8,8,0,0,0,200,96Z\"/>",
      volMuet: "<path d=\"M163.52,24.81a8,8,0,0,0-8.43.88L85.25,80H40A16,16,0,0,0,24,96v64a16,16,0,0,0,16,16H85.25l69.84,54.31A7.94,7.94,0,0,0,160,232a8,8,0,0,0,8-8V32A8,8,0,0,0,163.52,24.81Z\"/><path d=\"M235.31,128l18.35-18.34a8,8,0,0,0-11.32-11.32L224,116.69,205.66,98.34a8,8,0,0,0-11.32,11.32L212.69,128l-18.35,18.34a8,8,0,0,0,11.32,11.32L224,139.31l18.34,18.35a8,8,0,0,0,11.32-11.32Z\"/>",
      fermer: "<path d=\"M216.49,104.49l-80,80a12,12,0,0,1-17,0l-80-80a12,12,0,0,1,17-17L128,159l71.51-71.52a12,12,0,0,1,17,17Z\"/>",
      ecran: "<path d=\"M220,48V88a12,12,0,0,1-24,0V60H168a12,12,0,0,1,0-24h40A12,12,0,0,1,220,48ZM88,196H60V168a12,12,0,0,0-24,0v40a12,12,0,0,0,12,12H88a12,12,0,0,0,0-24Zm120-40a12,12,0,0,0-12,12v28H168a12,12,0,0,0,0,24h40a12,12,0,0,0,12-12V168A12,12,0,0,0,208,156ZM88,36H48A12,12,0,0,0,36,48V88a12,12,0,0,0,24,0V60H88a12,12,0,0,0,0-24Z\"/>",
      onde: "<path d=\"M60,96v64a12,12,0,0,1-24,0V96a12,12,0,0,1,24,0ZM88,20A12,12,0,0,0,76,32V224a12,12,0,0,0,24,0V32A12,12,0,0,0,88,20Zm40,32a12,12,0,0,0-12,12V192a12,12,0,0,0,24,0V64A12,12,0,0,0,128,52Zm40,32a12,12,0,0,0-12,12v64a12,12,0,0,0,24,0V96A12,12,0,0,0,168,84Zm40-16a12,12,0,0,0-12,12v96a12,12,0,0,0,24,0V80A12,12,0,0,0,208,68Z\"/>",
      ecranQuitter: "<path d=\"M148,96V48a12,12,0,0,1,24,0V84h36a12,12,0,0,1,0,24H160A12,12,0,0,1,148,96ZM96,148H48a12,12,0,0,0,0,24H84v36a12,12,0,0,0,24,0V160A12,12,0,0,0,96,148Zm112,0H160a12,12,0,0,0-12,12v48a12,12,0,0,0,24,0V172h36a12,12,0,0,0,0-24ZM96,36A12,12,0,0,0,84,48V84H48a12,12,0,0,0,0,24H96a12,12,0,0,0,12-12V48A12,12,0,0,0,96,36Z\"/>",
    };
    const svg = nom => `<svg viewBox="0 0 256 256" aria-hidden="true">${ICONES[nom]}</svg>`; // constantes ci-dessus
    const nommer = (b, titre) => { b.title = titre; b.setAttribute('aria-label', titre); };
    const icone = (b, nom) => {
      if (b.dataset.icone === nom) return;
      const avant = b.dataset.icone;
      b.dataset.icone = nom;
      b.innerHTML = svg(nom);
      if (avant) rejouer(b, 'vtp-pop');
    };
    const bouton = (classe, nomIcone, titre, parent) => {
      const b = el('button', 'vtp-bouton ' + classe, parent);
      b.type = 'button';
      icone(b, nomIcone);
      nommer(b, titre);
      return b;
    };

    const vue = el('div', 'vtp', document.body);
    vue.id = 'velours-plein';
    vue.hidden = true;
    vue.setAttribute('role', 'dialog');
    vue.setAttribute('aria-label', T.vue);

    // Fond : deux groupes de taches (fondu au changement de titre). Chaque tache est
    // un quart de la pochette, flouté à 40 px puis agrandi par le GPU, qui dérive
    // sur sa propre trajectoire : un dégradé vivant pour le prix de 4 textures.
    const fond = el('div', 'vtp-fond', vue);
    const groupes = [0, 1].map(() => {
      const g = el('div', 'vtp-groupe', fond);
      for (let k = 0; k < 4; k++) el('div', 'vtp-tache vtp-tache-' + k, g);
      return g;
    });
    // Canvas (vidéo en boucle de l'artiste) : Spotify la lit en VP9 segmenté dans son
    // panneau « En cours de lecture » ; on recopie ce flux plutôt que de la décoder deux fois.
    // Copies dessinées dans des <canvas> à chaque nouvelle image de la vidéo : un second
    // <video> (flux recopié) cale tout l'affichage sur 72 i/s, un canvas laisse 144 i/s.
    const video = el('canvas', 'vtp-canvas', fond);
    // Grain + assombrissement : sous la scène, ils ne voilent que le fond dépoli.
    el('div', 'vtp-grain', fond);
    // Scène : la vidéo en grand à gauche des paroles, fondue dans le fond.
    const imagesScene = [0, 1].map(() => { const i = el('img', 'vtp-scene-image', fond); i.alt = ''; return i; });
    const scene = el('canvas', 'vtp-scene', fond);

    const haut = el('div', 'vtp-haut', vue);
    const boutonsHaut = el('div', 'vtp-boutons-haut', haut);
    bouton('', 'fermer', T.fermer, boutonsHaut).onclick = () => fermer();
    const boutonEcran = bouton('', 'ecran', T.ecran, boutonsHaut);
    // Fond de scène : vidéo de l'artiste (Canvas) ou pochette, au choix (touche V).
    let modeFond = memo.lire('fond', 'video');
    const iconeFond = () => modeFond === 'video' ? 'video' : 'pochetteFond';
    const boutonFond = bouton('', iconeFond(), T.fond, boutonsHaut);
    boutonFond.onclick = () => {
      modeFond = modeFond === 'video' ? 'pochette' : 'video';
      memo.ecrire('fond', modeFond);
      icone(boutonFond, iconeFond());
      if (modeFond === 'pochette') { sourceCanvas = null; canvas(); } else guetterCanvas();
    };
    boutonEcran.onclick = () => basculerEcran();

    const gauche = el('section', 'vtp-gauche', vue);
    const cadre = el('div', 'vtp-cadre', gauche);
    const halo = el('div', 'vtp-halo', cadre);
    const pochetteAvant = el('img', 'vtp-pochette vtp-pochette-avant', cadre);
    pochetteAvant.alt = '';
    pochetteAvant.hidden = true;
    const pochette = el('img', 'vtp-pochette', cadre);
    pochette.alt = '';
    pochette.decoding = 'async';
    // Carte vivante : le Canvas prend la place de la pochette quand il existe.
    const carte = el('canvas', 'vtp-carte', cadre);

    const infos = el('div', 'vtp-infos', gauche);

    const textes = el('div', 'vtp-textes', infos);
    const ligneTitre = el('div', 'vtp-titre', textes);
    const titre = el('span', 'vtp-titre-texte', ligneTitre);
    const explicite = el('span', 'vtp-explicite', ligneTitre);
    explicite.textContent = 'E';
    explicite.title = T.explicite;
    const artiste = el('div', 'vtp-artiste', textes);
    const ecoutes = el('div', 'vtp-ecoutes', textes);
    const coeur = bouton('vtp-coeur', 'coeur', T.aimer, infos);
    coeur.onclick = () => { S.Player.toggleHeart(); setTimeout(majCoeur, 350); };

    const barre = el('div', 'vtp-barre', gauche);
    const piste = el('div', 'vtp-piste', barre);
    const rempli = el('div', 'vtp-rempli', piste);
    const tempsLu = el('span', 'vtp-temps', barre);
    // Qualité au centre, entre les temps (comme le badge Lossless d'Apple Music).
    const qualite = el('span', 'vtp-qualite', barre);
    // Mini égaliseur (barres CSS animées en scaleY) + mot + détails dépliés au survol.
    // Égaliseur : cinq barres pilotées en direct par l'analyse audio de Spotify.
    // Égaliseur dessiné dans un seul canvas : 11 calques de barres coûtaient plus que les paroles.
    const eq = el('canvas', 'vtp-eq', qualite);
    const EQ_N = 11, EQ_L = 1.5, EQ_PAS = 2.75, EQ_H = 14;
    let eqEcrit = '', eqCouleur = '';
    function dessinerEq(niv) {
      const cle = niv.map(v => v.toFixed(3)).join();
      if (cle === eqEcrit) return;
      eqEcrit = cle;
      const dpr = devicePixelRatio || 1, w = Math.ceil((EQ_N - 1) * EQ_PAS + EQ_L);
      if (eq.width !== Math.round(w * dpr)) { eq.width = Math.round(w * dpr); eq.height = Math.round(EQ_H * dpr); eqCouleur = ''; }
      const x = eq.getContext('2d');
      if (!eqCouleur) eqCouleur = getComputedStyle(qualite).color;
      x.setTransform(dpr, 0, 0, dpr, 0, 0);
      x.clearRect(0, 0, w, EQ_H);
      x.fillStyle = eqCouleur;
      x.beginPath();
      niv.forEach((v, k) => { const h = Math.max(EQ_L, v * EQ_H); x.roundRect(k * EQ_PAS, (EQ_H - h) / 2, EQ_L, h, EQ_L / 2); });
      x.fill();
    }
    const qualiteTexte = el('span', 'vtp-qualite-mot', qualite);
    const qualiteDetails = el('span', 'vtp-qualite-details', qualite);
    qualite.addEventListener('pointerdown', e => e.stopPropagation()); // pas de saut dans le titre
    const tempsReste = el('span', 'vtp-temps vtp-temps-fin', barre);

    // Contrôles repliables : à souris immobile ils se replient et la colonne se recentre.
    const controles = el('div', 'vtp-controles', gauche);
    const interieur = el('div', 'vtp-controles-interieur', controles);
    const commandes = el('div', 'vtp-commandes', interieur);
    const aleatoire = bouton('vtp-petit', 'aleatoire', T.aleatoire, commandes);
    aleatoire.onclick = () => { S.Player.toggleShuffle(); setTimeout(majModes, 250); };
    bouton('', 'prec', T.prec, commandes).onclick = () => S.Player.back();
    const lecture = bouton('vtp-lecture', 'lire', T.lire, commandes);
    lecture.onclick = () => S.Player.togglePlay();
    bouton('', 'suiv', T.suiv, commandes).onclick = () => S.Player.next();
    const repeter = bouton('vtp-petit', 'repeter', T.repeter, commandes);
    repeter.onclick = () => { S.Player.toggleRepeat(); setTimeout(majModes, 250); };

    const pied = el('div', 'vtp-pied', interieur);
    const muet = bouton('vtp-petit', 'volBas', T.muet, pied);
    const volume = el('div', 'vtp-volume', pied);
    const volPiste = el('div', 'vtp-piste', volume);
    const volRempli = el('div', 'vtp-rempli', volPiste);
    volume.setAttribute('role', 'slider');
    volume.setAttribute('aria-label', T.volume);
    volume.setAttribute('aria-valuemin', '0');
    volume.setAttribute('aria-valuemax', '100');
    volume.tabIndex = 0;
    const boutonParoles = bouton('vtp-petit vtp-bascule', 'paroles', T.paroles, pied);
    const boutonFile = bouton('vtp-petit vtp-bascule', 'file', T.file, pied);
    const ensuite = el('div', 'vtp-ensuite', gauche);

    const droite = el('section', 'vtp-droite', vue);
    const zone = el('div', 'vtp-paroles', droite);
    const liste = el('div', 'vtp-lignes', zone);
    // Mots cachés de l'arbre d'accessibilité (recalculé à chaque image sinon) ; la ligne
    // chantée est donnée aux lecteurs d'écran par l'étiquette de la zone.
    liste.setAttribute('aria-hidden', 'true');
    zone.setAttribute('role', 'region');
    const file = el('div', 'vtp-file', droite);
    el('div', 'vtp-file-titre', file).textContent = T.aSuivre;
    const fileListe = el('div', 'vtp-file-liste', file);

    let ouvert = false;
    let panneau = memo.lire('panneau', 'paroles'); // paroles | file | aucun
    let paroles = null; // { synchro, lignes, debuts, noeuds }
    let active = -2;
    let decalage = 0; // défilement manuel (molette)
    let repriseAuto = 0;
    let calme = 0;
    let minuteur = 0;
    let dernier = { pos: 0, t: 0 };
    let inclinaison = 0;
    let volAvantMuet = 0.5;

    // ---------- Barre de progression ----------
    // Une transition CSS linéaire jusqu'à la fin du titre, recalée seulement sur
    // lecture/pause/saut. Aucun calcul par image.
    function majBarre() {
      if (barre.classList.contains('vtp-glisse')) return;
      const d = S.Player.getDuration() || 0;
      const p = Math.min(S.Player.getProgress() || 0, d);
      rempli.style.transition = 'none';
      rempli.style.transform = `scaleX(${d ? p / d : 0})`;
      if (d && S.Player.isPlaying()) {
        void rempli.offsetWidth; // fige l'état de départ avant la transition
        rempli.style.transition = `transform ${d - p}ms linear`;
        rempli.style.transform = 'scaleX(1)';
      }
      majTemps(p);
    }
    // playbackQuality : losslessStatus 2 / bitrateLevel 6 quand Spotify lit en Lossless.
    function majQualite() {
      const q = S.Player.data?.playbackQuality ?? {};
      const sansPerte = q.losslessStatus === 2 || q.bitrateLevel >= 6;
      qualite.hidden = !sansPerte;
      if (!sansPerte) return;
      const details = [q.playingBitDepth && T.bits(q.playingBitDepth), q.playingSampleRateHz && (q.playingSampleRateHz / 1000).toLocaleString(LANGUE) + ' kHz'].filter(Boolean).join(' · ');
      if (qualiteTexte.textContent !== 'Lossless') qualiteTexte.textContent = 'Lossless';
      if (qualiteDetails.textContent !== details) qualiteDetails.textContent = details;
      qualite.setAttribute('aria-label', details ? 'Lossless, ' + details : 'Lossless');
    }
    function majTemps(p) {
      const d = S.Player.getDuration() || 0;
      const lu = outils.temps(p);
      const reste = '-' + outils.temps(d - p);
      if (tempsLu.textContent !== lu) tempsLu.textContent = lu;
      if (tempsReste.textContent !== reste) tempsReste.textContent = reste;
    }
    // Glisser sur une piste (progression ou volume) : aperçu immédiat, action au relâché.
    function glisser(zoneGlisse, pisteGlisse, remplissage, surFin, surMouvement) {
      const ratio = e => {
        const r = pisteGlisse.getBoundingClientRect();
        return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      };
      zoneGlisse.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        zoneGlisse.setPointerCapture(e.pointerId);
        zoneGlisse.classList.add('vtp-glisse');
        const bouge = ev => {
          const x = ratio(ev);
          remplissage.style.transition = 'none';
          remplissage.style.transform = `scaleX(${x})`;
          surMouvement?.(x);
        };
        const fin = ev => {
          zoneGlisse.removeEventListener('pointermove', bouge);
          zoneGlisse.removeEventListener('pointercancel', annule);
          zoneGlisse.classList.remove('vtp-glisse');
          surFin(ratio(ev));
        };
        const annule = () => {
          zoneGlisse.removeEventListener('pointermove', bouge);
          zoneGlisse.removeEventListener('pointerup', fin);
          zoneGlisse.classList.remove('vtp-glisse');
          majBarre();
          majVolume();
        };
        bouge(e);
        zoneGlisse.addEventListener('pointermove', bouge);
        zoneGlisse.addEventListener('pointerup', fin, { once: true });
        zoneGlisse.addEventListener('pointercancel', annule, { once: true });
      });
    }
    glisser(barre, piste, rempli,
      x => S.Player.seek(Math.round(x * (S.Player.getDuration() || 0))),
      x => majTemps(x * (S.Player.getDuration() || 0)));

    // ---------- Volume ----------
    function majVolume() {
      const v = S.Player.getVolume?.() ?? 0;
      volRempli.style.transition = '';
      volRempli.style.transform = `scaleX(${v})`;
      volume.setAttribute('aria-valuenow', String(Math.round(v * 100)));
      icone(muet, v === 0 ? 'volMuet' : v < 0.5 ? 'volBas' : 'volHaut');
      nommer(muet, v === 0 ? T.son : T.muet);
    }
    const regler = v => { S.Player.setVolume(Math.min(1, Math.max(0, v))); setTimeout(majVolume, 50); };
    glisser(volume, volPiste, volRempli, regler, x => S.Player.setVolume(x));
    muet.onclick = () => {
      const v = S.Player.getVolume?.() ?? 0;
      if (v > 0) volAvantMuet = v;
      regler(v > 0 ? 0 : volAvantMuet || 0.5);
    };
    volume.addEventListener('keydown', e => {
      const pas = { ArrowRight: 0.05, ArrowUp: 0.05, ArrowLeft: -0.05, ArrowDown: -0.05 }[e.key];
      if (!pas) return;
      e.preventDefault();
      regler((S.Player.getVolume() || 0) + pas);
    });
    volume.addEventListener('wheel', e => regler((S.Player.getVolume() || 0) - Math.sign(e.deltaY) * 0.04), { passive: true });

    // ---------- États ----------
    function majLecture() {
      const lit = S.Player.isPlaying();
      vue.classList.toggle('vtp-en-pause', !lit);
      icone(lecture, lit ? 'pause' : 'lire');
      nommer(lecture, lit ? T.pause : T.lire);
    }
    function majCoeur() {
      const aime = !!S.Player.getHeart?.();
      coeur.classList.toggle('vtp-actif', aime);
      icone(coeur, aime ? 'coeurPlein' : 'coeur');
      nommer(coeur, aime ? T.retirer : T.aimer);
    }
    function majModes() {
      aleatoire.classList.toggle('vtp-actif', !!S.Player.getShuffle?.());
      const r = S.Player.getRepeat?.() ?? 0; // 0 non, 1 contexte, 2 titre
      repeter.classList.toggle('vtp-actif', r > 0);
      icone(repeter, r === 2 ? 'repeterUn' : 'repeter');
    }
    function majPanneau() {
      boutonParoles.classList.toggle('vtp-actif', panneau === 'paroles');
      boutonFile.classList.toggle('vtp-actif', panneau === 'file');
      if (vue.dataset.panneau !== panneau) {
        const avant = vue.dataset.panneau;
        const bascule = () => { vue.dataset.panneau = panneau; };
        // Seul « aucun » change la disposition ; paroles <-> file reste un simple fondu.
        avant && (avant === 'aucun' || panneau === 'aucun') ? transition(bascule) : bascule();
      }
      if (panneau === 'file') majFile();
      else if (panneau === 'paroles') requestAnimationFrame(() => placer(true));
    }
    boutonParoles.onclick = () => { panneau = panneau === 'paroles' ? 'aucun' : 'paroles'; memo.ecrire('panneau', panneau); majPanneau(); };
    boutonFile.onclick = () => { panneau = panneau === 'file' ? 'paroles' : 'file'; memo.ecrire('panneau', panneau); majPanneau(); };

    // ---------- File d'attente ----------
    // État du lecteur : les ajouts manuels à la file arrivent en tête de nextItems.
    // Repli sur getQueue() si une version de Spotify ne fournit pas nextItems.
    function prochains() {
      const api = S.Platform.PlayerAPI;
      const brut = S.Player.data?.nextItems ?? (({ queued = [], nextUp = [] }) => [...queued, ...nextUp].map(t => t.contextTrack ?? t))(api?.getQueue?.() ?? {});
      return brut
        .map(t => {
          const m = t.metadata ?? {};
          const petite = t.images?.find(i => i.label === 'small')?.url || m.image_small_url || m.image_url;
          return { brut: t, m: { title: t.name || m.title, artist_name: t.artists?.map(a => a.name).join(', ') || m.artist_name, image_small_url: petite } };
        })
        .filter(t => t.m.title);
    }
    function majEnsuite() {
      const t = prochains()[0];
      ensuite.textContent = t ? `${T.ensuite} · ${t.m.title}${t.m.artist_name ? ' — ' + t.m.artist_name : ''}` : '';
    }
    function majFile() {
      if (!ouvert || panneau !== 'file') return;
      const t = prochains().slice(0, 40);
      fileListe.replaceChildren(...t.map(({ brut, m }, k) => {
        const ligne = el('button', 'vtp-file-ligne');
        ligne.style.setProperty('--k', k);
        ligne.type = 'button';
        const img = el('img', '', ligne);
        img.alt = '';
        img.loading = 'lazy';
        const image = m.image_small_url || m.image_url;
        if (image) img.src = image;
        const txt = el('span', 'vtp-file-textes', ligne);
        el('span', 'vtp-file-nom', txt).textContent = m.title;
        el('span', 'vtp-file-artiste', txt).textContent = m.artist_name || '';
        ligne.onclick = () => { try { S.Platform.PlayerAPI.skipTo(brut)?.catch?.(() => {}); } catch {} };
        return ligne;
      }));
      if (!t.length) el('div', 'vtp-file-vide', fileListe).textContent = T.fileVide;
    }
    S.Platform.PlayerAPI?.getEvents?.()?.addListener?.('queue_update', () => { if (ouvert) { majFile(); majEnsuite(); } });

    // Nombre d'écoutes (GraphQL getTrack.playcount), mis en cache par titre.
    const cacheEcoutes = new Map();
    const compact = new Intl.NumberFormat(LANGUE, { notation: 'compact', maximumFractionDigits: 1 });
    const exact = new Intl.NumberFormat(LANGUE);
    async function majEcoutes() {
      const uri = S.Player.data?.item?.uri || '';
      ecoutes.textContent = '';
      ecoutes.title = '';
      if (!uri.startsWith('spotify:track:') || !S.GraphQL.Definitions.getTrack) return;
      let n = cacheEcoutes.get(uri);
      if (n === undefined) {
        try {
          const r = await S.GraphQL.Request(S.GraphQL.Definitions.getTrack, { uri });
          n = Number(r?.data?.trackUnion?.playcount) || 0;
        } catch {
          n = 0;
        }
        cacheEcoutes.set(uri, n);
        borner(cacheEcoutes, 64);
      }
      if ((S.Player.data?.item?.uri || '') !== uri || n < 1000) return; // Spotify masque sous 1 000
      ecoutes.textContent = T.ecoutes(compact.format(n));
      ecoutes.title = T.ecoutes(exact.format(n));
      ecoutes.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, easing: 'ease' });
    }

    function majTitre() {
      const m = meta();
      const nouveauTitre = m.title || '';
      // Tous les artistes (feats compris) : metadata.artist_name ne donne que le principal.
      const artistes = (S.Player.data?.item?.artists ?? []).map(x => x?.name).filter(Boolean).join(', ') || m.artist_name;
      // Single : l'album porte le nom du titre, inutile de le répéter.
      const album = m.album_title && m.album_title.trim().toLowerCase() !== (m.title || '').trim().toLowerCase() ? m.album_title : '';
      const nouvelArtiste = [artistes, album].filter(Boolean).join(' — ');
      if (titre.textContent !== nouveauTitre || artiste.textContent !== nouvelArtiste) {
        changerTextes(() => {
          titre.textContent = nouveauTitre;
          explicite.hidden = m.is_explicit !== 'true';
          artiste.textContent = nouvelArtiste;
          majEcoutes();
        });
      }
      const grande = m.image_xlarge_url || m.image_large_url || m.image_url;
      majScene(grande);
      const petite = m.image_small_url || m.image_url || grande;
      if (grande && pochette.getAttribute('src') !== grande) {
        const ancienne = pochette.getAttribute('src');
        const poser = () => {
          if ((meta().image_xlarge_url || meta().image_large_url || meta().image_url) !== grande) return;
          pochette.src = grande;
          if (ancienne) {
            pochetteAvant.src = ancienne;
            pochetteAvant.hidden = false;
            rejouer(pochetteAvant, 'vtp-pochette-avant');
            rejouer(cadre, 'vtp-change');
          }
        };
        // Décodée avant le fondu : l'ancienne reste affichée tant que la nouvelle n'est pas prête.
        const pre = new Image();
        pre.src = grande;
        pre.decode().then(poser, poser);
      }
      if (petite) {
        halo.style.backgroundImage = urlCss(petite);
        const [avant, apres] = groupes[0].classList.contains('vtp-visible') ? groupes : [groupes[1], groupes[0]];
        if (avant.dataset.image !== petite) {
          for (const t of apres.children) t.style.backgroundImage = urlCss(petite);
          apres.dataset.image = petite;
          apres.classList.add('vtp-visible');
          avant.classList.remove('vtp-visible');
        }
      }
      majCoeur();
      majModes();
      majQualite();
      majEnsuite();
      majFile();
    }

    // Changement de disposition (avec/sans paroles, panneau) : FLIP. On mesure la colonne
    // avant/après et on n'anime qu'un transform, sans capture de page ni relayout animé.
    const ressort = 'cubic-bezier(0.22, 1, 0.36, 1)';
    function transition(f) {
      if (!ouvert || matchMedia('(prefers-reduced-motion: reduce)').matches) { f(); return echelleFond(); }
      const a = cadre.getBoundingClientRect();
      f();
      echelleFond(); // la hauteur des contrôles change selon la disposition
      const b = cadre.getBoundingClientRect();
      // La pochette se transforme vers sa nouvelle place et sa nouvelle taille (FLIP translate + scale).
      if (a.width && b.width && (Math.abs(a.left - b.left) + Math.abs(a.top - b.top) + Math.abs(a.width - b.width) > 1)) {
        cadre.animate([
          { transformOrigin: '0 0', transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})` },
          { transformOrigin: '0 0', transform: 'none' },
        ], { duration: 900, easing: ressort });
      }
      // Textes et contrôles : ils apparaissent à leur nouvelle place, en léger décalé.
      [infos, barre, controles, ensuite].forEach((n, k) => n.animate(
        [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }],
        { duration: 650, delay: 180 + k * 60, easing: ressort, fill: 'backwards' }));
      droite.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 600, delay: 250, easing: 'ease', fill: 'backwards' });
    }
    // Titre/artiste : ils s'effacent, changent, puis remontent en place.
    let titreEnCours = null;
    function changerTextes(maj) {
      if (!ouvert || !titre.textContent) return maj();
      titreEnCours?.cancel();
      titreEnCours = textes.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: 180, easing: 'ease-in', fill: 'forwards' });
      titreEnCours.finished.then(() => {
        maj();
        titreEnCours.cancel();
        titreEnCours = textes.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 650, easing: ressort });
      }, () => {});
    }

    // Relance une animation CSS d'entrée sur un élément.
    function rejouer(e, classe) {
      e.classList.remove(classe);
      void e.offsetWidth;
      e.classList.add(classe);
    }

    function echelleFond() {
      // Taches de 40 px : elles doivent couvrir ~80 % de la plus grande dimension.
      vue.style.setProperty('--vtp-echelle', (Math.max(innerWidth, innerHeight) * 0.8 / 40).toFixed(2));
      vue.style.setProperty('--vtp-taille', cadre.offsetWidth || 500);
      vue.style.setProperty('--vtp-h-controles', controles.offsetHeight + ensuite.offsetHeight + 'px');
    }

    // ---------- Paroles ----------
    const cacheParoles = new Map();
    let relance = 0;
    async function chargerParoles(essai = 0) {
      const uri = S.Player.data?.item?.uri || '';
      const id = uri.startsWith('spotify:track:') ? uri.split(':')[2] : null;
      active = -2;
      decalage = 0;
      clearTimeout(minuteur);
      clearTimeout(relance);
      if (!id) return afficherParoles(null);
      if (paroles) liste.classList.add('vtp-sortie');
      const depart = performance.now();
      let p = cacheParoles.get(id);
      if (p === undefined) {
        vue.classList.add('vtp-chargement');
        let passager = false;
        try {
          const r = await S.CosmosAsync.get(`https://spclient.wg.spotify.com/color-lyrics/v2/track/${id}?format=json&vocalRemoval=false&market=from_token`);
          // Cosmos renvoie les erreurs HTTP en objet { code } : seul 404 veut dire « pas de paroles ».
          passager = !!r?.code && r.code !== 404;
          p = outils.lignesDepuis(r);
        } catch (e) {
          passager = !/404/.test(String(e?.message ?? e));
          p = null;
        }
        if (passager) {
          // 429 / réseau : rien en cache, nouvel essai à 4, 8 puis 16 s.
          if (essai < 3) relance = setTimeout(() => { if (ouvert && (S.Player.data?.item?.uri || '') === uri) chargerParoles(essai + 1); }, 4000 * 2 ** essai);
        } else {
          cacheParoles.set(id, p);
          borner(cacheParoles, 40);
        }
      }
      if ((S.Player.data?.item?.uri || '') !== uri) return; // titre changé entre-temps
      // Laisse le fondu de sortie finir (350 ms) avant de poser les nouvelles lignes.
      const reste = 350 - (performance.now() - depart);
      if (reste > 0 && liste.classList.contains('vtp-sortie')) await new Promise(r => setTimeout(r, reste));
      if ((S.Player.data?.item?.uri || '') !== uri) return;
      afficherParoles(p);
    }

    function afficherParoles(p) {
      vue.classList.remove('vtp-chargement');
      liste.classList.remove('vtp-sortie');
      paroles = p && { ...p, debuts: p.lignes.map(l => l.debut) };
      if (vue.classList.contains('vtp-sans-paroles') !== !paroles) transition(() => vue.classList.toggle('vtp-sans-paroles', !paroles));
      vue.classList.toggle('vtp-non-synchro', !!paroles && !paroles.synchro);
      boutonParoles.disabled = !paroles;
      if (!paroles) return liste.replaceChildren();
      paroles.noeuds = paroles.lignes.map((l, i) => {
        const n = el('div', 'vtp-ligne' + (l.pause ? ' vtp-pause' : ''));
        if (l.pause) {
          for (let k = 0; k < 3; k++) el('span', 'vtp-point', n);
        } else {
          // Le texte est dans un span en ligne : son fond « découpé » court d'un
          // fragment de ligne à l'autre, d'où un remplissage ligne après ligne.
          for (const morceau of l.texte.split(/(\s+)/)) {
            if (!morceau) continue;
            if (/^\s+$/.test(morceau)) n.append(' ');
            else {
              const m = el('span', 'vtp-mot', n);
              m.textContent = morceau;
              m.dataset.t = morceau; // copie pour la lueur (::after)
            }
          }
        }
        if (paroles.synchro) n.dataset.i = i;
        return n;
      });
      liste.replaceChildren(...paroles.noeuds);
      rejouer(zone, 'vtp-arrivee');
      suivre(S.Player.getProgress() || 0, true, true);
    }

    // Avance de 120 ms : le fondu de la ligne a le temps de démarrer sur la voix.
    const AVANCE = 120;
    function suivre(pos, force, instantane) {
      if (!paroles?.synchro) return;
      const i = outils.indexLigne(paroles.debuts, pos + AVANCE);
      planifier(pos, i);
      if (i === active && !force) return;
      const avant = active;
      active = i;
      zone.setAttribute('aria-label', paroles.lignes[i]?.texte || '');
      paroles.noeuds.forEach((n, k) => {
        n.classList.toggle('vtp-passee', k < i);
        n.classList.toggle('vtp-active', k === i);
        // Flou selon la distance à la ligne chantée (0 à 3).
        const e = Math.abs(k - Math.max(i, 0));
        const d = String(e > 7 ? 4 : Math.min(3, e));
        if (n.dataset.d !== d) n.dataset.d = d;
      });
      remplir(pos);
      if (performance.now() <= repriseAuto) return;
      decalage = 0;
      // Grand saut (barre, clic sur une ligne lointaine) : fondu plutôt qu'une longue vague.
      if (!instantane && avant >= -1 && Math.abs(i - avant) > 3) {
        liste.classList.add('vtp-saut');
        setTimeout(() => { placer(true); requestAnimationFrame(() => liste.classList.remove('vtp-saut')); }, 160);
      } else placer(!!instantane, avant);
    }

    // Changement de ligne au moment exact, sans attendre le prochain événement (~100 ms).
    function planifier(pos, i) {
      clearTimeout(minuteur);
      const suivant = paroles?.debuts[i + 1];
      if (suivant === undefined || !S.Player.isPlaying()) return;
      minuteur = setTimeout(() => { if (ouvert) suivre(S.Player.getProgress() || 0); }, Math.max(0, suivant - (pos + AVANCE)));
    }

    // Remplissage de la ligne active (ou des points d'une pause), calé sur la position.
    function remplir(pos) {
      const n = paroles?.noeuds?.[active];
      if (!n) return;
      const duree = outils.dureeLigne(paroles.debuts, active, S.Player.getDuration(), paroles.lignes[active].texte);
      n.style.setProperty('--duree', duree + 'ms');
      n.style.setProperty('--retard', -(pos + AVANCE - paroles.debuts[active]) + 'ms');
      rejouer(n, 'vtp-remplit');
      // Un seul balayage à vitesse constante (en pixels) sur toute la ligne : chaque mot reçoit
      // sa part de la durée selon sa largeur affichée (+ l'espace qui le suit).
      const mots = [...n.querySelectorAll('.vtp-mot')];
      const em = parseFloat(getComputedStyle(n).fontSize) || 40;
      const larg = mots.map(m => m.offsetWidth);
      const total = larg.reduce((s, w) => s + w + em * 0.25, 0) || 1;
      let t = paroles.debuts[active];
      mots.forEach((m, k) => {
        const d = duree * (larg[k] + em * 0.25) / total;
        const r = ressorts.get(m) || { m, g: -em, cg: '', etat: '' };
        r.a = t; r.b = t + d; r.w = larg[k]; r.f = em * 0.45;
        ressorts.set(m, r);
        t += d;
      });
      // Ligne précédente : ses mots finissent leur ressort puis rendent la main au CSS.
      for (const r of ressorts.values()) if (!r.m.isConnected || !n.contains(r.m)) r.a = r.b = -1;
      lancerMots();
    }

    const ressorts = new Map();
    let imageMots = 0;
    let avantImage = 0;
    function lancerMots() { if (!imageMots) { avantImage = performance.now(); imageMots = requestAnimationFrame(animerMots); } }
    // Par image, seul le balayage karaoké (--g) avance. La lueur est une copie du mot
    // dessinée une fois sur son calque : la classe d'état ne fait varier que son opacité.
    function animerMots(maintenant) {
      imageMots = 0;
      const dt = Math.min(0.05, (maintenant - avantImage) / 1000);
      avantImage = maintenant;
      const pos = (S.Player.getProgress() || 0) + AVANCE;
      let finit = false;
      for (const r of ressorts.values()) {
        const fini = r.a < 0;
        const p = fini ? 1 : Math.max(0, Math.min(1, (pos - r.a) / (r.b - r.a)));
        // Ligne finie avant l'estimation : le balayage se termine vite mais sans sauter.
        const fin = r.w + r.f;
        r.g = fini ? r.g + (fin - r.g) * (1 - Math.exp(-dt * 12)) : -r.f + p * (r.w + 2 * r.f);
        const etat = fini ? '' : p >= 1 ? 'vtp-dit' : p > 0 ? 'vtp-chante' : '';
        if (etat !== r.etat) {
          r.m.classList.remove('vtp-dit', 'vtp-chante');
          if (etat) r.m.classList.add(etat);
          r.etat = etat;
        }
        if (fini && r.g > fin - 0.5 || !r.m.isConnected) {
          r.m.style.removeProperty('--g');
          ressorts.delete(r.m);
          continue;
        }
        if (fini) finit = true;
        const g = r.g.toFixed(1) + 'px';
        if (g !== r.cg) { r.m.style.setProperty('--g', g); r.cg = g; }
      }
      if (ressorts.size && ouvert && (S.Player.isPlaying() || finit)) lancerMots();
    }

    // Chaque ligne est translatée seule, avec un léger retard croissant sous la ligne
    // active : le bloc se déplace en vague. La ligne active se cale aux ~38 %.
    function placer(instantane, avant) {
      if (!paroles?.noeuds || panneau !== 'paroles') return;
      const cible = paroles.noeuds[Math.max(active, 0)];
      if (!cible) return;
      const y = paroles.synchro ? cible.offsetTop + cible.offsetHeight / 2 - zone.clientHeight * 0.38 : 0;
      const dy = -Math.round(y + decalage);
      const depart = Math.max(0, Math.min(active, avant ?? active) - 1);
      paroles.noeuds.forEach((n, k) => {
        const loin = k < depart - 2 || k > depart + 14; // hors champ : pas d'animation
        n.style.transitionDelay = instantane || loin || decalage ? '0ms' : `${Math.min(6, Math.max(0, k - depart)) * 28}ms`;
        n.style.setProperty('--y', dy + 'px');
        n.classList.toggle('vtp-sans-transition', !!instantane || loin);
      });
    }

    zone.addEventListener('wheel', e => {
      if (!paroles) return;
      decalage = Math.max(-liste.scrollHeight, Math.min(liste.scrollHeight, decalage + e.deltaY));
      repriseAuto = performance.now() + 3000;
      vue.classList.add('vtp-manuel');
      placer(true);
      clearTimeout(zone._reprise);
      zone._reprise = setTimeout(() => { decalage = 0; vue.classList.remove('vtp-manuel'); placer(); }, 3000);
    }, { passive: true });

    liste.addEventListener('click', e => {
      const i = e.target.closest('.vtp-ligne')?.dataset.i;
      if (i === undefined || !paroles) return;
      repriseAuto = 0;
      S.Player.seek(paroles.lignes[i].debut);
    });

    // ---------- Pouls (analyse audio) ----------
    // Spotify fournit, par segment de ~0,25 s, le volume (enveloppe en dB) et 12 notes.
    let analyse = null, analyseUri = '', iSeg = 0, imagePouls = 0, avantPouls = 0;
    const niveaux = Array(EQ_N).fill(0.08);
    const cibles = Array(EQ_N).fill(0);
    let volBas = -30, volHaut = -6; // plage de volume propre au titre (calme → fort)
    function chargerAnalyse() {
      const uri = S.Player.data?.item?.uri;
      if (!uri || uri === analyseUri) return;
      analyseUri = uri;
      analyse = null;
      iSeg = 0;
      S.getAudioData?.(uri).then(d => {
        if (analyseUri !== uri) return;
        analyse = d?.segments?.length ? d.segments : null;
        if (analyse) {
          // Normalisation par titre : 10e et 97e centiles des pics de volume.
          const pics = analyse.map(g => g.loudness_max).sort((a, b) => a - b);
          volBas = pics[Math.floor(pics.length * 0.1)];
          volHaut = Math.max(volBas + 6, pics[Math.floor(pics.length * 0.97)]);
        }
        lancerPouls();
      }, () => {});
    }
    function segmentA(t) {
      const s = analyse;
      if (!(s[iSeg]?.start <= t && !(s[iSeg + 1]?.start <= t))) {
        let lo = 0, hi = s.length - 1;
        while (lo < hi) { const m = (lo + hi + 1) >> 1; if (s[m].start <= t) lo = m; else hi = m - 1; }
        iSeg = lo;
      }
      const g = s[iSeg], d = t - g.start, pic = Math.max(g.loudness_max_time, 1e-3);
      const suite = s[iSeg + 1]?.loudness_start ?? g.loudness_max;
      const db = d < pic ? g.loudness_start + (g.loudness_max - g.loudness_start) * d / pic
        : g.loudness_max + (suite - g.loudness_max) * Math.min(1, (d - pic) / Math.max(g.duration - pic, 1e-3));
      return { niv: Math.max(0, Math.min(1, (db - volBas) / (volHaut - volBas))), notes: g.pitches, g, i: iSeg };
    }
    function lancerPouls() { if (!imagePouls && ouvert) { avantPouls = performance.now(); imagePouls = requestAnimationFrame(animerPouls); } }
    function animerPouls(n) {
      imagePouls = 0;
      const dt = Math.min(0.05, (n - avantPouls) / 1000);
      avantPouls = n;
      const joue = S.Player.isPlaying();
      const r = joue && analyse ? segmentA(((S.Player.getProgress() || 0) + AVANCE) / 1000) : null;
      let bouge = false;
      const N = EQ_N;
      for (let k = 0; k < N; k++) {
        // 12 notes réparties sur les barres (interpolées), volume très présent.
        const x = k * 11 / (N - 1), i = Math.floor(x), f = x - i;
        const note = r?.notes ? (r.notes[i] ?? 0) * (1 - f) + (r.notes[Math.min(11, i + 1)] ?? 0) * f : 0;
        cibles[k] = r ? r.niv ** 0.75 * (0.12 + 0.88 * note ** 1.6) : 0;
      }
      for (let k = 0; k < N; k++) {
        // Lissage entre voisines : la crête forme une courbe arrondie, pas des dents.
        const lisse = 0.2 * (cibles[k - 1] ?? cibles[k]) + 0.6 * cibles[k] + 0.2 * (cibles[k + 1] ?? cibles[k]);
        const cible = r ? 0.1 + 0.9 * Math.min(1, lisse * 1.7) : 0.08;
        niveaux[k] += (cible - niveaux[k]) * (1 - Math.exp(-dt * (cible > niveaux[k] ? 40 : 11)));
        if (Math.abs(cible - niveaux[k]) > 0.002) bouge = true;
      }
      dessinerEq(niveaux);
      if (ouvert && (joue || bouge)) lancerPouls();
    }

    // ---------- Pochette de scène ----------
    // Version 1500 px de la pochette (préfixe 82c1 au lieu de b273), décodée avant le fondu.
    let sceneActuelle = '';

    function majScene(url) {
      if (!url || url === sceneActuelle) return;
      sceneActuelle = url;
      const base = url.replace('spotify:image:', 'https://i.scdn.co/image/');
      const hd = base.replace('/ab67616d0000b273', '/ab67616d000082c1');
      const poser = src => {
        if (sceneActuelle !== url) return;
        const [visible, cachee] = imagesScene[0].classList.contains('vtp-visible') ? imagesScene : [imagesScene[1], imagesScene[0]];
        cachee.src = src;
        cachee.classList.add('vtp-visible');
        visible.classList.remove('vtp-visible');
      };
      const pre = new Image();
      pre.src = hd;
      pre.decode().then(() => poser(hd), () => {
        const repli = new Image();
        repli.src = base;
        repli.decode().then(() => poser(base), () => {});
      });
    }

    // ---------- Canvas ----------
    let sourceCanvas = null;
    let essaisCanvas = 0;
    let ancienCanvas = '';
    function canvas() {
      const s = modeFond === 'pochette' ? null : [...document.querySelectorAll('video')].find(v => v.readyState >= 2 && v.videoWidth && !v.paused && v.currentSrc !== ancienCanvas);
      if (s !== sourceCanvas) {
        sourceCanvas = s || null;
        premiereImage = false;
        if (s) {
          // Scène à 75 % (nette même en plein écran, sans à-coups mesurés), carte à moitié.
          const w = Math.round(s.videoWidth / 2), h = Math.round(s.videoHeight / 2);
          scene.width = Math.round(s.videoWidth * 0.75);
          scene.height = Math.round(s.videoHeight * 0.75);
          carte.width = w;
          carte.height = h;
          video.width = 24;
          video.height = Math.round(24 * h / w);
          s.requestVideoFrameCallback(boucleCanvas(s));
        }
      }
      const appliquer = () => {
        vue.classList.toggle('vtp-avec-canvas', !!sourceCanvas);
      };
      // Affichée seulement une fois sa première image dessinée : jamais de cadre vide.
      if (sourceCanvas && !premiereImage) imagePrete = appliquer;
      else appliquer();
    }
    let premiereImage = false;
    let imagePrete = null;
    const toiles = () => [video, scene, carte].map(c => [c, c.getContext('2d')]);
    let contextes = null;
    // Une boucle par source : elle s'arrête d'elle-même quand la source change ou à la fermeture.
    const boucleCanvas = s => () => {
      if (s !== sourceCanvas || !ouvert) return;
      contextes ??= toiles();
      for (const [c, x] of contextes) x.drawImage(s, 0, 0, c.width, c.height);
      if (!premiereImage) { premiereImage = true; imagePrete?.(); imagePrete = null; }
      s.requestVideoFrameCallback(boucleCanvas(s));
    };
    // Spotify charge la vidéo quelques centaines de ms après le titre : on la guette 8 s au plus.
    function guetterCanvas() {
      clearTimeout(essaisCanvas);
      let n = 0;
      const essai = () => {
        if (!ouvert) return;
        canvas();
        if (!sourceCanvas && ++n < 16) essaisCanvas = setTimeout(essai, 500);
      };
      essai();
    }

    // ---------- Ouverture / fermeture ----------
    function ouvrir(enEcran) {
      if (!ouvert) {
        ouvert = true;
        vue.hidden = false;
        // L'interface de Spotify, cachée sous la vue, n'est plus ni stylée ni peinte.
        racine.classList.add('vtp-ouverte');
        rejouer(vue, 'vtp-entree');
        echelleFond();
        majPanneau();
        majTitre();
        majLecture();
        majVolume();
        chargerAnalyse();
        lancerPouls();
        majBarre();
        chargerParoles();
        majJam();
        guetterCanvas();
        addEventListener('resize', auRedimensionnement);
        vue.addEventListener('pointermove', bouger);
        reveiller();
      }
      if (enEcran && !document.fullscreenElement) vue.requestFullscreen?.().catch(() => {});
    }
    function fermer() {
      if (!ouvert) return;
      ouvert = false;
      vue.hidden = true;
      racine.classList.remove('vtp-ouverte');
      clearTimeout(minuteur);
      clearTimeout(essaisCanvas);
      sourceCanvas = null;
      cancelAnimationFrame(imageMots);
      imageMots = 0; // sinon lancerMots() croit la boucle active à la réouverture : plus de balayage
      if (document.fullscreenElement === vue) document.exitFullscreen?.().catch(() => {});
      removeEventListener('resize', auRedimensionnement);
      vue.removeEventListener('pointermove', bouger);
      clearTimeout(calme);
    }
    function basculerEcran() {
      memo.ecrire('ecran', document.fullscreenElement ? 'non' : 'oui');
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      else vue.requestFullscreen?.().catch(() => {});
    }
    document.addEventListener('fullscreenchange', () => {
      const plein = document.fullscreenElement === vue;
      icone(boutonEcran, plein ? 'ecranQuitter' : 'ecran');
      nommer(boutonEcran, plein ? T.ecranQuitter : T.ecran);
    });
    function auRedimensionnement() {
      echelleFond();
      placer(true);
    }
    // Souris immobile 2,5 s : le curseur et les boutons s'effacent.
    function reveiller() {
      vue.classList.remove('vtp-calme');
      clearTimeout(calme);
      calme = setTimeout(() => vue.classList.add('vtp-calme'), 2500);
    }
    // La pochette s'incline très légèrement vers la souris (une écriture par image au plus).
    function bouger(e) {
      reveiller();
      if (inclinaison) return;
      inclinaison = requestAnimationFrame(() => {
        inclinaison = 0;
        cadre.style.setProperty('--rx', ((0.5 - e.clientY / innerHeight) * 7).toFixed(2) + 'deg');
        cadre.style.setProperty('--ry', ((e.clientX / innerWidth - 0.5) * 9).toFixed(2) + 'deg');
      });
    }

    // Les boutons Paroles et Plein écran de Spotify ouvrent notre vue.
    // Phase de capture sur window : on passe avant les gestionnaires de Spotify.
    addEventListener('click', e => {
      const b = e.target.closest?.('[data-testid="lyrics-button"], [data-testid="fullscreen-mode-button"]');
      if (!b) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (ouvert && b.dataset.testid === 'lyrics-button') fermer();
      else ouvrir(b.dataset.testid === 'fullscreen-mode-button' || memo.lire('ecran', 'oui') === 'oui');
    }, true);

    addEventListener('keydown', e => {
      if (!ouvert || e.target.closest?.('input, textarea, [contenteditable="true"], [role="slider"]')) return;
      // Spotify ne quitte pas le plein écran sur Échap : 1er appui = sortir, 2e = fermer.
      if (e.key === 'Escape') document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : fermer();
      else if (e.key === 'f' || e.key === 'F') basculerEcran();
      else if (e.key === 'l' || e.key === 'L') boutonParoles.click();
      else if (e.key === 'q' || e.key === 'Q') boutonFile.click();
      else if (e.key === 'v' || e.key === 'V') boutonFond.click();
      else if (e.key === ' ') { e.preventDefault(); S.Player.togglePlay(); }
      else return;
      e.stopPropagation();
    }, true);

    // ---------- Événements de lecture ----------
    S.Player.addEventListener('onprogress', () => {
      if (!ouvert) return;
      const pos = S.Player.getProgress() || 0;
      const t = performance.now();
      // Saut détecté (clic sur une ligne, barre de Spotify…) : on recale barre et remplissage.
      const saut = Math.abs(pos - (dernier.pos + (S.Player.isPlaying() ? t - dernier.t : 0))) > 1200;
      dernier = { pos, t };
      // Ouverte juste après le démarrage : les métadonnées arrivent sans songchange.
      if (!titre.textContent && meta().title) { majTitre(); chargerParoles(); }
      if (saut) majBarre();
      else majTemps(pos);
      majQualite(); // la qualité se fixe quelques secondes après le début du titre
      suivre(pos, saut);
    });
    S.Player.addEventListener('onplaypause', () => {
      if (!ouvert) return;
      majLecture();
      majBarre();
      if (paroles?.synchro) {
        const pos = S.Player.getProgress() || 0;
        remplir(pos);
        planifier(pos, active);
        lancerMots();
      }
      lancerPouls();
    });

    // ---------- Jam ----------
    const jam = S.Platform.SocialConnectAPI;
    // La pastille est un bouton : elle ouvre le panneau Jam / appareils de Spotify
    // (copier le lien, inviter, gérer ou arrêter le Jam).
    function creerPastille(classe) {
      const p = el('button', classe);
      p.type = 'button';
      el('span', 'vt-jam-avatars', p);
      el('span', '', p);
      p.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        ouvrirJam();
      });
      return p;
    }
    function ouvrirJam() {
      // Le panneau s'ouvre dans l'interface de Spotify, cachée sous notre vue.
      if (ouvert) fermer();
      // 1. Le bouton « Se connecter à un appareil » de Spotify, s'il est là.
      const natif = document.querySelector([
        '[data-testid="device-picker-icon-button"]',
        '.main-connectBar-connectBar',
        '.Root__now-playing-bar button[aria-label*="device" i]',
        '.Root__now-playing-bar button[aria-label*="appareil" i]',
        '.Root__now-playing-bar button[aria-label*="Jam" i]',
      ].join(', '));
      if (natif) { natif.click(); return; }
      // 2. Sinon, l'API des panneaux de Spotify.
      try {
        const ids = S._reservedPanelIds || {};
        const id = ids.Devices ?? ids.ConnectDevices ?? Object.entries(ids).find(([k]) => /device|connect/i.test(k))?.[1];
        if (id != null) S.Platform?.PanelAPI?.openPanel?.(id);
      } catch {}
    }
    // [pastille, où la poser]
    const pastilles = [
      [creerPastille('vt-jam'), () => document.querySelector('[data-testid="now-playing-widget-v2"]')],
      [creerPastille('vt-jam vt-jam-plein'), () => (ouvert ? vue : null)],
    ];
    function majJam() {
      const membres = jam.currentSession?.sessionMembers ?? [];
      racine.toggleAttribute('data-vt-jam', membres.length > 0);
      if (!membres.length) return;
      for (const [pastille, hote] of pastilles) {
        // Les vues peuvent être recréées : on raccroche la pastille si besoin.
        const h = hote();
        if (h && pastille.parentElement !== h) h.append(pastille);
        remplirPastille(pastille, membres);
      }
    }
    function remplirPastille(pastille, membres) {
      const [avatars, libelle] = pastille.children;
      avatars.replaceChildren(...membres.slice(0, 4).map(p => {
        if (p.imageUrl?.startsWith('https://')) {
          const img = el('img');
          img.src = p.imageUrl;
          img.alt = '';
          img.loading = 'lazy';
          return img;
        }
        const initiale = el('span');
        initiale.textContent = (p.displayName || '?').trim().charAt(0).toUpperCase();
        return initiale;
      }));
      libelle.textContent = `Jam · ${membres.length}`;
      // Noms venant d'autres comptes : textContent / title uniquement, jamais innerHTML.
      const noms = membres.map(p => p.displayName + (p.isCurrentUser ? ` (${T.vous})` : ''));
      pastille.title = [...noms, '', T.gererJam].join('\n');
      pastille.setAttribute('aria-label', `Jam · ${membres.length}. ${T.gererJam}`);
    }
    const evenements = jam.getEvents?.()?._emitter;
    for (const nom of ['update', 'session_ended', 'joined', 'left']) {
      evenements?.addListener?.(nom, () => queueMicrotask(majJam));
    }

    S.Player.addEventListener('songchange', () => {
      couleur();
      majJam(); // le widget est souvent re-rendu au changement de titre
      if (!ouvert) return;
      majTitre();
      majLecture();
      majBarre();
      chargerAnalyse();
      chargerParoles();
      // L'ancienne vidéo reste quelques instants chez Spotify : on l'écarte, et la nôtre
      // s'efface en fondu (le flux garde sa dernière image) au lieu de passer au noir.
      ancienCanvas = sourceCanvas?.currentSrc || '';
      sourceCanvas = null;
      vue.classList.remove('vtp-avec-canvas');
      setTimeout(guetterCanvas, 400);
    });
    couleur();
    majJam();
  })();
})();
