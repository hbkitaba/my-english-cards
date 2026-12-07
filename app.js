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
        this.cardCount = document.getElementById('card-count');
        this.resultText = document.getElementById('result-text');
        this.feedbackText = document.getElementById('feedback-text');

        this.initEventListeners();
        this.initAudio();
        this.initSpeechSynthesis();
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
        this.loadBtn.addEventListener('click', () => this.fileInput.click());
        this.fileInput.addEventListener('change', (e) => this.loadFile(e));
        this.nextBtn.addEventListener('click', () => this.handleNext());
        this.prevBtn.addEventListener('click', () => this.handlePrev());
        this.card.addEventListener('click', () => this.toggleFlip());
        this.readBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.readAloud();
        });
        this.testBtn.addEventListener('click', () => this.startSpeechRecognition());
        this.recordBtn.addEventListener('click', () => this.playRecording());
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

    async loadFile(e) {
        const file = e.target.files[0];
        if (!file) return;

        const content = await file.text();
        this.parseMarkdown(content);

        if (this.cards.length > 0) {
            this.currentIndex = -1;
            this.showToast(`${this.cards.length}枚のカードを読み込みました`);
            this.handleNext();
        }
    }

    parseMarkdown(content) {
        this.cards = [];
        const lines = content.split('\n');
        let currentJa = '';
        let currentEn = '';

        const saveCard = () => {
            if (currentJa && currentEn) {
                this.cards.push({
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
    }

    handleNext() {
        if (this.cards.length === 0) return;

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
        this.currentIndex--;
        this.showCard(false);
        this.updateUI();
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

    updateUI() {
        this.cardCount.textContent = `カード: ${this.currentIndex + 1}/${this.cards.length}`;
        this.prevBtn.disabled = this.currentIndex <= 0;
        this.readBtn.disabled = this.currentIndex === -1;
        this.testBtn.disabled = !this.isFlipped;
        this.recordBtn.disabled = !this.recordedAudioUrl;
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

    speakText(text, lang, langPrefix, rate, voices) {
        // Stop any current speech
        window.speechSynthesis.cancel();

        const uttr = new SpeechSynthesisUtterance(text);
        uttr.lang = lang;
        uttr.rate = rate;

        const voice = this.selectVoice(voices, langPrefix);
        if (voice) uttr.voice = voice;

        window.speechSynthesis.speak(uttr);
    }

    readAloud() {
        if (this.currentIndex === -1 || !('speechSynthesis' in window)) return;
        const card = this.cards[this.currentIndex];
        const isEnglish = this.isFlipped;
        const text = isEnglish ? card.english : card.japanese;
        const lang = isEnglish ? 'en-US' : 'ja-JP';
        const langPrefix = isEnglish ? 'en' : 'ja';
        const rate = isEnglish ? 0.9 : 1.0; // Slightly slower for English clarity

        const requestId = ++this.speechRequestId;
        const voices = this.getAvailableVoices();

        if (voices.length > 0) {
            // Speak synchronously in the user gesture handler for iOS/iPadOS Safari compatibility
            this.speakText(text, lang, langPrefix, rate, voices);
            return;
        }

        // Wait for async voice list loading on desktop browsers before the first utterance
        this.waitForVoices().then((loadedVoices) => {
            if (requestId !== this.speechRequestId) return;
            this.speakText(text, lang, langPrefix, rate, loadedVoices);
        });
    }

    async startSpeechRecognition() {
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
