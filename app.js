class FlashcardApp {
    constructor() {
        this.cards = [];
        this.currentIndex = -1;
        this.isFlipped = false;
        this.mediaRecorder = null;
        this.audioChunks = [];
        this.recordedAudioUrl = null;
        this.isListening = false;
        this.recognition = null;
        this.voices = [];
        this.speechRequestId = 0;
        this.isContinuousPlaying = false;
        this.continuousSessionId = 0;
        this.continuousTimer = null;
        this.continuousPauseResolve = null;
        this.currentUtterance = null;
        this.currentUtteranceResolve = null;
        this.playQueue = [];
        this.queuePos = 0;
        this.wakeLock = null;
        this.storageKey = 'flashcard_last_file_v1';
        this.handleDbName = 'FlashcardAppDB';
        this.handleStoreName = 'handles';
        this.handleKey = 'lastFileHandle';
        this.currentFileName = '';
        this.lastFileHandle = null;

        // Elements
        this.card = document.getElementById('flashcard');
        this.jaText = document.getElementById('japanese-text');
        this.enText = document.getElementById('english-text');
        this.nextBtn = document.getElementById('next-btn');
        this.prevBtn = document.getElementById('prev-btn');
        this.readBtn = document.getElementById('read-btn');
        this.testBtn = document.getElementById('test-btn');
        this.recordBtn = document.getElementById('play-recording-btn');
        this.fileInput = document.getElementById('file-input');
        this.loadBtn = document.getElementById('load-btn');
        this.reloadBtn = document.getElementById('reload-btn');
        this.fileNameEl = document.getElementById('file-name');
        this.cardCount = document.getElementById('card-count');
        this.resultText = document.getElementById('result-text');
        this.feedbackText = document.getElementById('feedback-text');
        this.continuousBtn = document.getElementById('continuous-btn');
        this.repeatCheckbox = document.getElementById('repeat-checkbox');
        this.randomCheckbox = document.getElementById('random-checkbox');

        this.initEventListeners();
        this.initAudio();
        this.initSpeechSynthesis();
        this.restoreLastFile();
        this.initSavedFileHandle();
        this.registerServiceWorker();
    }

    registerServiceWorker() {
        if ('serviceWorker' in navigator) {
            window.addEventListener('load', () => {
                const swContent = `
                    self.addEventListener('install', (e) => self.skipWaiting());
                    self.addEventListener('fetch', (e) => e.respondWith(fetch(e.request)));
                `;
                const blob = new Blob([swContent], { type: 'text/javascript' });
                const url = URL.createObjectURL(blob);
                navigator.serviceWorker.register(url).catch(err => console.log('SW register failed', err));
            });
        }
    }

    initEventListeners() {
        this.loadBtn.addEventListener('click', () => this.openFilePicker());
        this.reloadBtn.addEventListener('click', () => this.reloadFromSavedHandle());
        this.fileInput.addEventListener('change', (e) => this.loadFile(e));
        this.nextBtn.addEventListener('click', () => this.handleNext());
        this.prevBtn.addEventListener('click', () => this.handlePrev());
        this.card.addEventListener('click', () => this.handleManualFlip());
        this.readBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.readAloud();
        });
        this.testBtn.addEventListener('click', () => this.startSpeechRecognition());
        this.recordBtn.addEventListener('click', () => this.playRecording());
        this.continuousBtn.addEventListener('click', () => this.toggleContinuousPlay());
        this.repeatCheckbox.addEventListener('change', () => {
            this.syncOptionToggleStyle(this.repeatCheckbox);
            if (this.isContinuousPlaying) {
                this.updateContinuousStatus(this.resultText.textContent);
            }
        });
        this.randomCheckbox.addEventListener('change', () => {
            this.syncOptionToggleStyle(this.randomCheckbox);
            this.handleRandomOptionChange();
        });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && this.isContinuousPlaying && !this.wakeLock) {
                this.requestWakeLock();
            }
        });
    }

    initAudio() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            console.warn('MediaDevices API not supported');
        }
    }

    initSpeechSynthesis() {
        if (!('speechSynthesis' in window)) return;

        const updateVoices = () => {
            const loaded = window.speechSynthesis.getVoices();
            if (loaded.length > 0) {
                this.voices = loaded;
            }
        };

        // Trigger asynchronous voice list loading on desktop browsers at startup
        updateVoices();
        if (typeof window.speechSynthesis.addEventListener === 'function') {
            window.speechSynthesis.addEventListener('voiceschanged', updateVoices);
        } else {
            window.speechSynthesis.onvoiceschanged = updateVoices;
        }
    }

    openHandleDB() {
        if (!('indexedDB' in window)) return Promise.resolve(null);
        return new Promise((resolve) => {
            const req = indexedDB.open(this.handleDbName, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(this.handleStoreName)) {
                    db.createObjectStore(this.handleStoreName);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        });
    }

    async runHandleTx(mode, operation) {
        let db = null;
        try {
            db = await this.openHandleDB();
            if (!db) return null;
            return await new Promise((resolve) => {
                const tx = db.transaction(this.handleStoreName, mode);
                const store = tx.objectStore(this.handleStoreName);
                const req = operation(store);
                tx.oncomplete = () => resolve(req ? req.result : true);
                tx.onerror = () => resolve(null);
            });
        } catch (err) {
            console.warn('IndexedDB handle operation failed:', err);
            return null;
        } finally {
            if (db) db.close();
        }
    }

    saveFileHandle(handle) {
        return this.runHandleTx('readwrite', (store) => store.put(handle, this.handleKey));
    }

    loadFileHandle() {
        return this.runHandleTx('readonly', (store) => store.get(this.handleKey));
    }

    clearFileHandle() {
        return this.runHandleTx('readwrite', (store) => store.delete(this.handleKey));
    }

    saveLastFile(fileName, content) {
        try {
            localStorage.setItem(this.storageKey, JSON.stringify({ fileName, content }));
        } catch (err) {
            console.warn('Failed to cache file in localStorage:', err);
        }
    }

    restoreLastFile() {
        try {
            const raw = localStorage.getItem(this.storageKey);
            if (!raw) return;
            const data = JSON.parse(raw);
            if (data && data.fileName && data.content) {
                this.applyLoadedContent(data.fileName, data.content, false);
            }
        } catch (err) {
            console.warn('Failed to restore cached file:', err);
        }
    }

    async initSavedFileHandle() {
        if (!('showOpenFilePicker' in window)) return;
        const handle = await this.loadFileHandle();
        if (!handle) return;

        this.lastFileHandle = handle;
        this.updateUI();

        // Silently refresh from disk if read permission is already granted
        try {
            const perm = await handle.queryPermission({ mode: 'read' });
            if (perm === 'granted') {
                const file = await handle.getFile();
                const content = await file.text();
                const parsed = this.parseMarkdown(content);
                if (parsed.length > 0) {
                    const cachedRaw = localStorage.getItem(this.storageKey);
                    const cachedContent = cachedRaw ? JSON.parse(cachedRaw).content : null;
                    if (content !== cachedContent) {
                        this.applyLoadedContent(file.name, content, false);
                    }
                }
            }
        } catch (err) {
            console.warn('Background handle refresh skipped:', err);
        }
    }

    async openFilePicker() {
        if (!('showOpenFilePicker' in window)) {
            this.fileInput.click();
            return;
        }

        const baseOptions = {
            types: [{
                description: 'Markdownファイル',
                accept: { 'text/markdown': ['.md'] }
            }],
            multiple: false
        };

        let handle = null;
        try {
            const savedHandle = this.lastFileHandle || await this.loadFileHandle();
            try {
                const options = savedHandle ? { ...baseOptions, startIn: savedHandle } : baseOptions;
                [handle] = await window.showOpenFilePicker(options);
            } catch (err) {
                if (err.name === 'AbortError') return;
                // Retry without startIn if the remembered folder/file handle is no longer valid
                if (savedHandle) {
                    [handle] = await window.showOpenFilePicker(baseOptions);
                } else {
                    throw err;
                }
            }
        } catch (err) {
            if (err.name === 'AbortError') return;
            console.warn('showOpenFilePicker failed, falling back to file input:', err);
            this.fileInput.click();
            return;
        }

        if (!handle) return;
        const file = await handle.getFile();
        const content = await file.text();
        if (this.applyLoadedContent(file.name, content)) {
            this.lastFileHandle = handle;
            await this.saveFileHandle(handle);
            this.updateUI();
        }
    }

    async reloadFromSavedHandle() {
        if (!this.lastFileHandle) return;
        try {
            let perm = await this.lastFileHandle.queryPermission({ mode: 'read' });
            if (perm !== 'granted') {
                perm = await this.lastFileHandle.requestPermission({ mode: 'read' });
            }
            if (perm !== 'granted') {
                this.showToast('ファイルへのアクセス許可が得られませんでした');
                return;
            }
            const file = await this.lastFileHandle.getFile();
            const content = await file.text();
            this.applyLoadedContent(file.name, content);
        } catch (err) {
            console.warn('Reload from saved handle failed:', err);
            this.showToast('再読込できませんでした。ファイルを開き直してください');
        }
    }

    applyLoadedContent(fileName, content, showNotification = true) {
        const parsedCards = this.parseMarkdown(content);
        if (parsedCards.length === 0) {
            if (showNotification) {
                this.showToast('有効なカードが見つかりませんでした');
            }
            return false;
        }

        this.stopContinuousPlay();
        this.cards = parsedCards;
        this.currentFileName = fileName;
        this.saveLastFile(fileName, content);

        this.currentIndex = -1;
        this.handleNext();
        if (showNotification) {
            this.showToast(`${this.cards.length}枚のカードを読み込みました`);
        }
        return true;
    }

    async loadFile(e) {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;

        const content = await file.text();
        if (this.applyLoadedContent(file.name, content)) {
            this.lastFileHandle = null;
            this.clearFileHandle();
            this.updateUI();
        }
    }

    parseMarkdown(content) {
        const parsed = [];
        const lines = content.split('\n');
        let currentJa = '';
        let currentEn = '';

        const saveCard = () => {
            if (currentJa && currentEn) {
                parsed.push({
                    japanese: currentJa.trim(),
                    english: currentEn.trim()
                });
            }
            currentJa = '';
            currentEn = '';
        };

        lines.forEach(line => {
            const stripped = line.trim();
            if (!stripped || stripped.startsWith('#') || stripped.startsWith('- [x]')) {
                saveCard();
                return;
            }

            if (stripped.startsWith('- [ ]')) {
                saveCard();
                currentJa = stripped.substring(5).trim();
            } else if (currentJa && (line.startsWith('    - ') || line.startsWith('\t- '))) {
                const en = line.replace(/^\s*-\s*/, '').trim();
                currentEn = currentEn ? `${currentEn} ${en}` : en;
            } else if (currentJa && currentEn && stripped && (line.startsWith('    ') || line.startsWith('\t'))) {
                currentEn += ` ${stripped}`;
            }
        });
        saveCard();
        return parsed;
    }

    handleNext() {
        if (this.cards.length === 0) return;
        this.stopContinuousPlay();

        // State: Japanese -> English -> Read -> Next Card
        if (this.currentIndex === -1) {
            this.currentIndex = 0;
            this.showCard(false);
        } else if (!this.isFlipped) {
            this.toggleFlip(true);
        } else {
            this.currentIndex = (this.currentIndex + 1) % this.cards.length;
            this.showCard(false);
        }
        this.updateUI();
    }

    handlePrev() {
        if (this.currentIndex <= 0) return;
        this.stopContinuousPlay();
        this.currentIndex--;
        this.showCard(false);
        this.updateUI();
    }

    handleManualFlip() {
        if (this.currentIndex === -1) return;
        this.stopContinuousPlay();
        this.toggleFlip();
    }

    showCard(flipped) {
        const card = this.cards[this.currentIndex];
        this.jaText.textContent = card.japanese;
        this.enText.textContent = card.english;
        this.isFlipped = flipped;

        if (flipped) {
            this.card.classList.add('is-flipped');
        } else {
            this.card.classList.remove('is-flipped');
        }

        // Reset test results
        this.resultText.style.color = '';
        this.resultText.textContent = '';
        this.feedbackText.textContent = '';
        this.cleanupRecording();
    }

    toggleFlip(forceState) {
        if (this.currentIndex === -1) return;
        this.isFlipped = forceState !== undefined ? forceState : !this.isFlipped;
        this.card.classList.toggle('is-flipped', this.isFlipped);
        this.updateUI();
    }

    syncOptionToggleStyle(checkbox) {
        const label = checkbox.closest('.option-toggle');
        if (label) {
            label.classList.toggle('active', checkbox.checked);
        }
    }

    updateUI() {
        this.fileNameEl.textContent = this.currentFileName || 'ファイル未選択';
        this.reloadBtn.hidden = !this.lastFileHandle;
        this.cardCount.textContent = `カード: ${this.currentIndex + 1}/${this.cards.length}`;
        this.prevBtn.disabled = this.currentIndex <= 0;
        this.readBtn.disabled = this.currentIndex === -1;
        this.testBtn.disabled = !this.isFlipped || this.isContinuousPlaying;
        this.recordBtn.disabled = !this.recordedAudioUrl;
        this.continuousBtn.disabled = this.cards.length === 0;
        this.continuousBtn.textContent = this.isContinuousPlaying ? '⏹ 連続再生を停止' : '▶ 連続再生';
        this.continuousBtn.classList.toggle('playing', this.isContinuousPlaying);
    }

    getAvailableVoices() {
        if (!('speechSynthesis' in window)) return [];
        const current = window.speechSynthesis.getVoices();
        if (current.length > 0) {
            this.voices = current;
        }
        return this.voices;
    }

    waitForVoices(timeoutMs = 1000) {
        return new Promise((resolve) => {
            const voices = this.getAvailableVoices();
            if (voices.length > 0) {
                resolve(voices);
                return;
            }

            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (typeof window.speechSynthesis.removeEventListener === 'function') {
                    window.speechSynthesis.removeEventListener('voiceschanged', onVoicesChanged);
                }
                resolve(this.getAvailableVoices());
            };

            const onVoicesChanged = () => {
                if (window.speechSynthesis.getVoices().length > 0) {
                    finish();
                }
            };

            if (typeof window.speechSynthesis.addEventListener === 'function') {
                window.speechSynthesis.addEventListener('voiceschanged', onVoicesChanged);
            }
            const timer = setTimeout(finish, timeoutMs);
        });
    }

    selectVoice(voices, langPrefix) {
        return voices.find(v => v.lang.toLowerCase().startsWith(langPrefix) && v.name.includes('Google')) ||
            voices.find(v => v.lang.toLowerCase().startsWith(langPrefix));
    }

    createUtterance(text, isEnglish, voices) {
        const lang = isEnglish ? 'en-US' : 'ja-JP';
        const langPrefix = isEnglish ? 'en' : 'ja';
        const rate = isEnglish ? 0.9 : 1.0; // Slightly slower for English clarity

        const uttr = new SpeechSynthesisUtterance(text);
        uttr.lang = lang;
        uttr.rate = rate;

        const voice = this.selectVoice(voices, langPrefix);
        if (voice) uttr.voice = voice;

        return uttr;
    }

    speakText(text, isEnglish, voices) {
        // Stop any current speech
        window.speechSynthesis.cancel();

        const uttr = this.createUtterance(text, isEnglish, voices);
        this.currentUtterance = uttr;
        window.speechSynthesis.speak(uttr);
    }

    readAloud() {
        if (this.currentIndex === -1 || !('speechSynthesis' in window)) return;
        this.stopContinuousPlay();

        const card = this.cards[this.currentIndex];
        const isEnglish = this.isFlipped;
        const text = isEnglish ? card.english : card.japanese;

        const requestId = ++this.speechRequestId;
        const voices = this.getAvailableVoices();

        if (voices.length > 0) {
            // Speak synchronously in the user gesture handler for iOS/iPadOS Safari compatibility
            this.speakText(text, isEnglish, voices);
            return;
        }

        // Wait for async voice list loading on desktop browsers before the first utterance
        this.waitForVoices().then((loadedVoices) => {
            if (requestId !== this.speechRequestId) return;
            this.speakText(text, isEnglish, loadedVoices);
        });
    }

    shuffleArray(arr) {
        const copy = [...arr];
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [copy[i], copy[j]] = [copy[j], copy[i]];
        }
        return copy;
    }

    buildPlayQueue(fromStart = false) {
        const indices = this.cards.map((_, i) => i);
        if (this.randomCheckbox.checked) {
            const shuffled = this.shuffleArray(indices);
            // Avoid repeating the same card consecutively across repeat cycles
            if (fromStart && shuffled.length > 1 && shuffled[0] === this.currentIndex) {
                const swapIdx = 1 + Math.floor(Math.random() * (shuffled.length - 1));
                [shuffled[0], shuffled[swapIdx]] = [shuffled[swapIdx], shuffled[0]];
            }
            return shuffled;
        }
        const startIdx = (!fromStart && this.currentIndex >= 0) ? this.currentIndex : 0;
        return indices.slice(startIdx);
    }

    handleRandomOptionChange() {
        if (!this.isContinuousPlaying) return;
        if (this.randomCheckbox.checked) {
            const remaining = this.playQueue.slice(this.queuePos + 1);
            this.playQueue = [
                ...this.playQueue.slice(0, this.queuePos + 1),
                ...this.shuffleArray(remaining)
            ];
        } else {
            const sequentialRest = [];
            for (let i = this.currentIndex + 1; i < this.cards.length; i++) {
                sequentialRest.push(i);
            }
            this.playQueue = [
                ...this.playQueue.slice(0, this.queuePos + 1),
                ...sequentialRest
            ];
        }
        this.updateContinuousStatus(this.resultText.textContent);
    }

    updateContinuousStatus(statusMsg) {
        this.resultText.style.color = '';
        this.resultText.textContent = statusMsg;
        const flags = [];
        if (this.repeatCheckbox.checked) flags.push('repeat');
        if (this.randomCheckbox.checked) flags.push('random');
        const flagSuffix = flags.length > 0 ? ` (${flags.join(', ')})` : '';
        this.feedbackText.textContent = `再生順: ${this.queuePos + 1}/${this.playQueue.length}${flagSuffix}`;
    }

    speakAndWait(text, isEnglish, sessionId) {
        return new Promise((resolve) => {
            if (sessionId !== this.continuousSessionId) {
                resolve();
                return;
            }

            const voices = this.getAvailableVoices();
            const uttr = this.createUtterance(text, isEnglish, voices);
            this.currentUtterance = uttr;

            let settled = false;
            const done = () => {
                if (settled) return;
                settled = true;
                if (this.currentUtterance === uttr) {
                    this.currentUtterance = null;
                }
                if (this.currentUtteranceResolve === done) {
                    this.currentUtteranceResolve = null;
                }
                resolve();
            };

            this.currentUtteranceResolve = done;
            uttr.onend = done;
            uttr.onerror = done;

            window.speechSynthesis.speak(uttr);
        });
    }

    waitContinuousPause(ms, sessionId) {
        return new Promise((resolve) => {
            if (sessionId !== this.continuousSessionId) {
                resolve();
                return;
            }
            this.continuousPauseResolve = resolve;
            this.continuousTimer = setTimeout(() => {
                this.continuousTimer = null;
                this.continuousPauseResolve = null;
                resolve();
            }, ms);
        });
    }

    toggleContinuousPlay() {
        if (this.isContinuousPlaying) {
            this.stopContinuousPlay();
        } else {
            this.startContinuousPlay();
        }
    }

    async requestWakeLock() {
        if (!('wakeLock' in navigator) || this.wakeLock) return;
        try {
            const lock = await navigator.wakeLock.request('screen');
            if (!this.isContinuousPlaying) {
                lock.release().catch(() => { });
                return;
            }
            this.wakeLock = lock;
            lock.addEventListener('release', () => {
                if (this.wakeLock === lock) {
                    this.wakeLock = null;
                }
            });
        } catch (err) {
            console.warn('Wake Lock request failed:', err);
        }
    }

    releaseWakeLock() {
        if (!this.wakeLock) return;
        const lock = this.wakeLock;
        this.wakeLock = null;
        lock.release().catch(() => { });
    }

    async startContinuousPlay() {
        if (this.cards.length === 0 || !('speechSynthesis' in window)) return;
        if (this.isListening) {
            this.stopSpeechRecognition();
        }

        if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
            window.speechSynthesis.cancel();
        }

        this.isContinuousPlaying = true;
        const sessionId = ++this.continuousSessionId;
        this.playQueue = this.buildPlayQueue(false);
        this.queuePos = 0;
        this.updateUI();

        // Request screen wake lock without awaiting before first speechSynthesis.speak()
        // so iOS/iPadOS Safari keeps synchronous user activation for playback
        this.requestWakeLock();

        const voices = this.getAvailableVoices();
        if (voices.length === 0) {
            await this.waitForVoices();
            if (sessionId !== this.continuousSessionId) return;
        }

        await this.runContinuousLoop(sessionId);
    }

    async runContinuousLoop(sessionId) {
        const playbackSteps = [
            { isEnglish: true, label: '英語 (1回目 / 全2回)', pauseAfterMs: 400 },
            { isEnglish: true, label: '英語 (2回目 / 全2回)', pauseAfterMs: 500 },
            { isEnglish: false, label: '日本語 (1回目 / 全1回)', pauseAfterMs: 500 },
            { isEnglish: true, label: '英語 (1回目 / 全3回)', pauseAfterMs: 400 },
            { isEnglish: true, label: '英語 (2回目 / 全3回)', pauseAfterMs: 400 },
            { isEnglish: true, label: '英語 (3回目 / 全3回)', pauseAfterMs: 800 }
        ];

        while (sessionId === this.continuousSessionId && this.queuePos < this.playQueue.length) {
            const cardIdx = this.playQueue[this.queuePos];
            const card = this.cards[cardIdx];

            this.currentIndex = cardIdx;
            this.showCard(playbackSteps[0].isEnglish);

            for (const step of playbackSteps) {
                if (sessionId !== this.continuousSessionId) return;

                if (this.isFlipped !== step.isEnglish) {
                    this.toggleFlip(step.isEnglish);
                }
                this.updateContinuousStatus(`連続再生中: ${step.label}`);

                const text = step.isEnglish ? card.english : card.japanese;
                await this.speakAndWait(text, step.isEnglish, sessionId);
                if (sessionId !== this.continuousSessionId) return;

                await this.waitContinuousPause(step.pauseAfterMs, sessionId);
                if (sessionId !== this.continuousSessionId) return;
            }

            this.queuePos++;
            if (this.queuePos >= this.playQueue.length && this.repeatCheckbox.checked) {
                this.playQueue = this.buildPlayQueue(true);
                this.queuePos = 0;
            }
        }

        if (sessionId === this.continuousSessionId) {
            this.stopContinuousPlay(true);
        }
    }

    stopContinuousPlay(completed = false) {
        if (!this.isContinuousPlaying && !completed) return;
        this.isContinuousPlaying = false;
        this.continuousSessionId++;

        if (this.continuousTimer) {
            clearTimeout(this.continuousTimer);
            this.continuousTimer = null;
        }
        if (this.continuousPauseResolve) {
            const resolvePause = this.continuousPauseResolve;
            this.continuousPauseResolve = null;
            resolvePause();
        }
        if ('speechSynthesis' in window) {
            window.speechSynthesis.cancel();
        }
        if (this.currentUtteranceResolve) {
            const resolveUtterance = this.currentUtteranceResolve;
            this.currentUtteranceResolve = null;
            resolveUtterance();
        }
        this.currentUtterance = null;
        this.releaseWakeLock();

        this.updateUI();
        if (completed) {
            this.resultText.style.color = '#10b981';
            this.resultText.textContent = '連続再生が完了しました。';
            this.feedbackText.textContent = '';
        } else if (this.resultText.textContent.startsWith('連続再生中:')) {
            this.resultText.style.color = '';
            this.resultText.textContent = '連続再生を停止しました。';
            this.feedbackText.textContent = '';
        }
    }

    async startSpeechRecognition() {
        this.stopContinuousPlay();
        if (this.isListening) {
            this.stopSpeechRecognition();
            return;
        }

        const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!Recognition) {
            this.showToast('このブラウザは音声認識に対応していません。ChromeまたはSafariをお使いください。');
            return;
        }

        this.isListening = true;
        this.recognition = new Recognition();
        this.recognition.lang = 'en-US';
        this.recognition.interimResults = true;
        this.recognition.continuous = true;

        this.resultText.textContent = '聴いています... (話し終えたらボタンを押して終了)';
        this.testBtn.textContent = '⏹️ 停止して結果を見る';
        this.testBtn.classList.add('listening');

        // Start Recording simultaneously
        this.startRecording();

        let finalTranscript = '';
        let interimTranscript = '';

        this.recognition.onresult = (event) => {
            interimTranscript = '';
            let newFinal = '';
            for (let i = event.resultIndex; i < event.results.length; ++i) {
                if (event.results[i].isFinal) {
                    newFinal += event.results[i][0].transcript;
                } else {
                    interimTranscript += event.results[i][0].transcript;
                }
            }
            finalTranscript += newFinal;

            const currentTotal = (finalTranscript + interimTranscript).trim();
            if (currentTotal) {
                this.resultText.textContent = `認識中: ${currentTotal}`;
            }
        };

        this.recognition.onerror = (event) => {
            console.error('Speech Recognition Error:', event.error);
            if (event.error !== 'no-speech' && event.error !== 'aborted') {
                this.resultText.textContent = `エラー: ${event.error}`;
                this.stopSpeechRecognition();
            }
        };

        this.recognition.onend = () => {
            if (!this.isListening) { // Only process results if recognition was stopped by user/error, not by internal toggle
                const finalResult = (finalTranscript + interimTranscript).trim();
                if (finalResult) {
                    this.displayResult(finalResult);
                } else {
                    this.resultText.textContent = '音声が検出されませんでした。';
                }
            }
        };

        this.recognition.start();
    }

    stopSpeechRecognition() {
        this.isListening = false;
        if (this.recognition) {
            this.recognition.stop();
        }
        this.stopRecording();
        this.testBtn.textContent = '🎤 音読テスト';
        this.testBtn.classList.remove('listening');
        this.updateUI();
    }

    async startRecording() {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

            // iPad/Safari supports audio/mp4, Chrome supports audio/webm
            const mimeType = MediaRecorder.isTypeSupported('audio/mp4')
                ? 'audio/mp4'
                : 'audio/webm';

            this.mediaRecorder = new MediaRecorder(stream, { mimeType });
            this.audioChunks = [];

            this.mediaRecorder.ondataavailable = (e) => {
                if (e.data.size > 0) this.audioChunks.push(e.data);
            };

            this.mediaRecorder.onstop = () => {
                const audioBlob = new Blob(this.audioChunks, { type: mimeType });
                this.recordedAudioUrl = URL.createObjectURL(audioBlob);
                this.updateUI();
            };

            this.mediaRecorder.start();
        } catch (err) {
            console.error('録音開始エラー:', err);
        }
    }

    stopRecording() {
        if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
            this.mediaRecorder.stop();
            this.mediaRecorder.stream.getTracks().forEach(track => track.stop());
        }
    }

    playRecording() {
        if (this.recordedAudioUrl) {
            const audio = new Audio(this.recordedAudioUrl);
            audio.play();
        }
    }

    cleanupRecording() {
        if (this.recordedAudioUrl) {
            URL.revokeObjectURL(this.recordedAudioUrl);
            this.recordedAudioUrl = null;
        }
        this.updateUI();
    }

    displayResult(recognizedText) {
        const targetText = this.cards[this.currentIndex].english;
        this.resultText.textContent = `認識結果: ${recognizedText}`;

        const normalize = (s) => s.toLowerCase().replace(/[^\w\s]/g, '').trim();
        const normTarget = normalize(targetText);
        const normRecognized = normalize(recognizedText);

        if (normTarget === normRecognized) {
            this.resultText.style.color = '#10b981';
            this.resultText.textContent += ' (Perfect!)';
            this.feedbackText.textContent = '素晴らしい！正確に発音できています。';
        } else {
            this.resultText.style.color = '#f59e0b';
            this.generateFeedback(targetText, recognizedText);
        }
    }

    generateFeedback(target, recognized) {
        const normalize = (s) => s.toLowerCase().replace(/[^\w\s]/g, '').trim();
        const targetWords = normalize(target).split(/\s+/);
        const recognizedWords = normalize(recognized).split(/\s+/);

        const missing = targetWords.filter(w => !recognizedWords.includes(w));

        let feedback = '';
        if (missing.length > 0) {
            feedback += `聞き取れなかった単語: ${missing.join(', ')}\n`;

            const adviceMap = {
                'th': ' "th" は舌を歯に挟んで。',
                'r': ' "r" は舌を丸めて。',
                'l': ' "l" は舌先を前歯の裏に。',
                'v': ' "v" は下唇を軽く噛んで。',
                'f': ' "f" も下唇を軽く噛んで。'
            };

            const uniqueAdvice = new Set();
            missing.forEach(word => {
                Object.keys(adviceMap).forEach(sound => {
                    if (word.includes(sound)) uniqueAdvice.add(adviceMap[sound]);
                });
            });

            if (uniqueAdvice.size > 0) {
                feedback += Array.from(uniqueAdvice).join('');
            } else {
                feedback += ' 滑らかに繋げて読む（リンキング）を意識しましょう。';
            }
        }

        this.feedbackText.textContent = feedback;
    }

    showToast(msg) {
        const toast = document.getElementById('toast');
        toast.textContent = msg;
        toast.classList.add('show');
        setTimeout(() => toast.classList.remove('show'), 3000);
    }
}

document.addEventListener('DOMContentLoaded', () => {
    window.app = new FlashcardApp();
});
