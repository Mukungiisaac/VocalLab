document.addEventListener('DOMContentLoaded', () => {
    // Initialize Lucide icons
    lucide.createIcons();

    // Elements
    const recordBtn = document.getElementById('recordBtn');
    const micIcon = document.getElementById('micIcon');
    const statusText = document.getElementById('statusText');
    const subStatusText = document.getElementById('subStatusText');
    const feedbackList = document.getElementById('feedbackList');
    const feedbackAlert = document.getElementById('feedbackAlert');
    const alertTitle = document.getElementById('alertTitle');
    const alertDescription = document.getElementById('alertDescription');
    const analyzeBtn = document.querySelector('.btn-primary'); // Get AI Voice Feedback
    const refreshBtn = document.querySelector('.refresh-icon');
    const scoreDisplay = document.querySelector('.score');

    let lastBlob = null;
    let lastResult = null;

    let mediaRecorder;
    let audioChunks = [];
    let isRecording = false;
    let recordingStream;

    function createPitchChartConfig(labels, targetData, performanceData, yMin, yMax) {
        return {
            type: 'line',
            data: {
                labels,
                datasets: [
                    {
                        label: 'Target',
                        data: targetData,
                        borderColor: '#94a3b8',
                        borderWidth: 2,
                        borderDash: [6, 6],
                        tension: 0.35,
                        pointRadius: 0,
                        spanGaps: true
                    },
                    {
                        label: 'Your Performance',
                        data: performanceData,
                        borderColor: '#7c3aed',
                        borderWidth: 3,
                        backgroundColor: 'rgba(124, 58, 237, 0.18)',
                        fill: true,
                        tension: 0.35,
                        pointRadius: 3,
                        pointHoverRadius: 5,
                        pointBackgroundColor: '#8b5cf6',
                        spanGaps: true
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                scales: {
                    y: {
                        min: yMin,
                        max: yMax,
                        beginAtZero: false,
                        grid: { color: 'rgba(255, 255, 255, 0.05)' },
                        ticks: {
                            color: '#94a3b8',
                            callback: value => `${Math.round(value)}Hz`
                        }
                    },
                    x: {
                        grid: { display: false },
                        ticks: { color: '#94a3b8' }
                    }
                },
                plugins: {
                    legend: { display: false }
                }
            }
        };
    }

    function renderPlaceholderChart() {
        const labels = ['Start', 'Phrase 1', 'Phrase 2', 'Phrase 3', 'End'];
        const targetData = [262, 294, 330, 349, 392];
        const performanceData = [null, null, null, null, null];

        if (pitchChart) {
            pitchChart.destroy();
        }

        pitchChart = new Chart(
            document.getElementById('pitchChart').getContext('2d'),
            createPitchChartConfig(labels, targetData, performanceData, 220, 420)
        );
    }

    // Chart.js initialization
    let pitchChart = null;
    renderPlaceholderChart();

    let animationId;
    let audioContext;
    let analyser;
    let dataArray;

    // Recording Logic
    recordBtn.addEventListener('click', async () => {
        if (!isRecording) {
            await startRecording();
        } else {
            stopRecording();
        }
    });

    analyzeBtn.addEventListener('click', async () => {
        if (isRecording) {
            stopRecording();
            return;
        }
        if (lastResult) {
            displayResults(lastResult);
            return;
        }
        if (lastBlob) {
            await analyzeAudio(lastBlob);
        } else {
            statusText.innerText = "No Recording";
            subStatusText.innerText = "Please record something first.";
        }
    });

    refreshBtn.addEventListener('click', () => {
        window.location.reload();
    });

    async function startRecording() {
        try {
            if (audioContext && audioContext.state !== 'closed') {
                await audioContext.close();
            }

            lastResult = null;
            lastBlob = null;
            renderPlaceholderChart();
            if (scoreDisplay) scoreDisplay.innerText = '---';
            feedbackList.innerHTML = '';
            feedbackAlert.classList.add('hidden');

            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            recordingStream = stream;
            
            // Visualizer Setup
            audioContext = new (window.AudioContext || window.webkitAudioContext)();
            const source = audioContext.createMediaStreamSource(stream);
            analyser = audioContext.createAnalyser();
            analyser.fftSize = 256;
            source.connect(analyser);
            
            const bufferLength = analyser.frequencyBinCount;
            dataArray = new Uint8Array(bufferLength);
            
            drawWaveform();

            mediaRecorder = new MediaRecorder(stream, { mimeType: getSupportedMimeType() });
            audioChunks = [];

            mediaRecorder.ondataavailable = (event) => {
                audioChunks.push(event.data);
            };

            mediaRecorder.onstop = async () => {
                // Stop mic tracks immediately
                if (recordingStream) {
                    recordingStream.getTracks().forEach(track => track.stop());
                    recordingStream = null;
                }

                try {
                    if (audioChunks.length === 0) {
                        throw new Error("No audio data captured.");
                    }

                    statusText.innerText = "Converting...";
                    subStatusText.innerText = "Encoding audio...";

                    const mimeType = mediaRecorder.mimeType;
                    console.log("Recorded mimeType:", mimeType, "chunks:", audioChunks.length);

                    const webmBlob = new Blob(audioChunks, { type: mimeType });
                    console.log("Blob size:", webmBlob.size, "bytes");

                    const arrayBuffer = await webmBlob.arrayBuffer();

                    // Decode audio — audioContext must still be open here
                    let audioBuffer;
                    try {
                        audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
                        console.log("Decoded audio:", audioBuffer.duration.toFixed(2), "s,", audioBuffer.sampleRate, "Hz");
                    } catch (e) {
                        console.error("decodeAudioData failed:", e);
                        throw new Error("Audio decoding failed: " + e.message);
                    }

                    // Encode to WAV
                    const wavBlob = audioBufferToWav(audioBuffer);
                    console.log("WAV blob size:", wavBlob.size, "bytes");
                    lastBlob = wavBlob;

                    // Now safe to close audioContext
                    if (audioContext && audioContext.state !== 'closed') {
                        await audioContext.close();
                    }

                    await analyzeAudio(wavBlob);

                } catch (err) {
                    console.error('Audio processing error:', err);
                    statusText.innerText = "Processing Error";
                    statusText.classList.remove('analyzing');
                    subStatusText.innerText = err.message;
                    
                    // Show alert for error
                    feedbackAlert.classList.remove('hidden');
                    alertTitle.innerText = "Processing Failed";
                    alertDescription.innerText = err.message;

                    if (audioContext && audioContext.state !== 'closed') {
                        await audioContext.close();
                    }
                }
            };

            mediaRecorder.start();
            isRecording = true;
            recordBtn.classList.add('recording');
            micIcon.setAttribute('data-lucide', 'square');
            lucide.createIcons();
            statusText.innerText = "Sing Now...";
            subStatusText.innerText = "Recording your vocal performance";
        } catch (err) {
            console.error('Error accessing microphone:', err);
            alert('Microphone access denied or not available.');
        }
    }

    function stopRecording() {
        mediaRecorder.stop();
        cancelAnimationFrame(animationId);
        
        isRecording = false;
        recordBtn.classList.remove('recording');
        micIcon.setAttribute('data-lucide', 'mic');
        lucide.createIcons();
        statusText.innerText = "Analyzing";
        statusText.classList.add('analyzing');
        subStatusText.innerText = "Processing your vocal signature";
    }

    async function findBackendPort() {
        // Try same origin first (when served from FastAPI)
        try {
            const res = await fetch('/ping', { signal: AbortSignal.timeout(500) });
            if (res.ok) return '';  // empty string = same origin
        } catch (_) {}
        // Fallback: scan localhost ports
        for (let port = 8000; port <= 8020; port++) {
            try {
                const res = await fetch(`http://localhost:${port}/ping`, { signal: AbortSignal.timeout(500) });
                if (res.ok) return `http://localhost:${port}`;
            } catch (_) {}
        }
        return null;
    }

    async function analyzeAudio(blob) {
        const formData = new FormData();
        formData.append('file', blob, 'recording.wav');

        const base = await findBackendPort();
        if (base === null) {
            statusText.innerText = "Analysis Failed";
            statusText.classList.remove('analyzing');
            subStatusText.innerText = "Check backend connection";
            feedbackAlert.classList.remove('hidden');
            alertTitle.innerText = "Backend Unavailable";
            alertDescription.innerText = "Start the analyzer service and try again.";
            return;
        }

        try {
            const response = await fetch(`${base}/analyze`, {
                method: 'POST',
                body: formData
            });

            console.log("Response status:", response.status);
            if (!response.ok) {
                const errorText = await response.text();
                console.error("Analysis failed with text:", errorText);
                throw new Error('Analysis failed: ' + errorText);
            }

            const result = await response.json();
            console.log("=== Backend result ===", result.feedback, "score:", result.accuracy_score, "points:", result.pitch_over_time?.length);
            lastResult = result;
            displayResults(result);
        } catch (err) {
            console.error('Analysis error:', err);
            statusText.innerText = "Analysis Failed";
            statusText.classList.remove('analyzing');
            subStatusText.innerText = "Check backend connection";
            feedbackAlert.classList.remove('hidden');
            alertTitle.innerText = "Backend Unavailable";
            alertDescription.innerText = "Start the analyzer service and try again.";
        }
    }

    function drawWaveform() {
        const canvas = document.getElementById('waveform');
        const canvasCtx = canvas.getContext('2d');
        const width = canvas.width;
        const height = canvas.height;

        function draw() {
            animationId = requestAnimationFrame(draw);
            analyser.getByteFrequencyData(dataArray);

            canvasCtx.clearRect(0, 0, width, height);
            
            const barWidth = (width / dataArray.length) * 2.5;
            let barHeight;
            let x = 0;

            for (let i = 0; i < dataArray.length; i++) {
                barHeight = (dataArray[i] / 255) * height;
                
                // Beautiful gradient bars
                const gradient = canvasCtx.createLinearGradient(0, height, 0, 0);
                gradient.addColorStop(0, '#7c3aed');
                gradient.addColorStop(1, '#ec4899');
                
                canvasCtx.fillStyle = gradient;
                canvasCtx.fillRect(x, height - barHeight, barWidth, barHeight);

                x += barWidth + 1;
            }
        }
        draw();
    }

    function displayResults(data) {
        try {
        console.log("=== displayResults called ===", JSON.stringify(data).slice(0, 200));
        statusText.classList.remove('analyzing');
        
        // Handle "No voice detected" or other error states from backend
        if (!Number.isFinite(data.average_pitch)) {
            statusText.innerText = "No Analysis Data";
            subStatusText.innerText = data.feedback || "Try singing louder.";
            feedbackAlert.classList.remove('hidden');
            alertTitle.innerText = data.feedback || "Detection Failed";
            alertDescription.innerText = data.tip || "We couldn't hear you clearly.";
            feedbackList.innerHTML = '';
            return;
        }

        statusText.innerText = "Recording Complete";
        const pointCount = data.pitch_over_time ? data.pitch_over_time.length : 0;
        const score = data.points ?? Math.round(data.accuracy_score ?? 0);
        const notes = Array.isArray(data.notes) && data.notes.length > 0 ? data.notes.join(', ') : 'No stable notes';
        subStatusText.innerText = `Score: ${score}/100 | Avg: ${data.average_pitch.toFixed(1)}Hz | Notes: ${notes}`;

        // Update score badge with real score from backend
        if (scoreDisplay) scoreDisplay.innerText = `${score}/100`;

        // Update Chart — destroy and recreate to guarantee render
        if (pointCount > 0) {
            console.log("Updating chart with points:", pointCount, data);

            const yMin = Math.min(...data.target_pitch, ...data.pitch_over_time) - 20;
            const yMax = Math.max(...data.target_pitch, ...data.pitch_over_time) + 20;

            pitchChart.destroy();
            pitchChart = new Chart(
                document.getElementById('pitchChart').getContext('2d'),
                createPitchChartConfig(
                    data.time_stamps.map(t => `${t}s`),
                    data.target_pitch,
                    data.pitch_over_time,
                    yMin,
                    yMax
                )
            );
        } else {
            console.warn("No pitch points received from backend");
            renderPlaceholderChart();
        }

        // Show Feedback Alert
        feedbackAlert.classList.remove('hidden');
        alertTitle.innerText = data.feedback;
        alertDescription.innerText = data.tip;
        
        // Color coding based on status
        if (data.feedback.includes("Excellent") || data.feedback.includes("Good")) {
            feedbackAlert.style.background = "rgba(34, 197, 94, 0.1)";
            feedbackAlert.style.borderColor = "rgba(34, 197, 94, 0.2)";
            feedbackAlert.querySelector('.alert-icon').style.color = "#22c55e";
        } else {
            feedbackAlert.style.background = "rgba(239, 68, 68, 0.1)";
            feedbackAlert.style.borderColor = "rgba(239, 68, 68, 0.2)";
            feedbackAlert.querySelector('.alert-icon').style.color = "#ef4444";
        }

        // Add detailed segment feedback to sidebar
        feedbackList.innerHTML = ''; // Clear old
        
        // Add Summary Item
        const summaryItem = document.createElement('div');
        summaryItem.className = 'feedback-item';
        summaryItem.innerHTML = `
            <span class="feedback-tag tag-success">SESSION SUMMARY</span>
            <p class="feedback-text">Detected Notes: <strong>${(data.notes || []).join(' -> ') || 'No stable notes detected'}</strong></p>
        `;
        feedbackList.appendChild(summaryItem);

        // Add Specific Accuracy Markers
        const segments = ["Beginning", "Middle", "End"];
        const segmentSize = Math.floor(data.accuracy.length / 3);
        
        segments.forEach((seg, idx) => {
            const start = idx * segmentSize;
            const end = (idx + 1) * segmentSize;
            const slice = data.accuracy.slice(start, end);
            
            const flats = slice.filter(s => s === 'flat').length;
            const sharps = slice.filter(s => s === 'sharp').length;
            
            let segStatus = "On Pitch";
            let tagClass = "tag-success";
            if (flats > slice.length * 0.3) { segStatus = "Flat"; tagClass = "tag-error"; }
            else if (sharps > slice.length * 0.3) { segStatus = "Sharp"; tagClass = "tag-warning"; }

            const segItem = document.createElement('div');
            segItem.className = 'feedback-item';
            segItem.innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px">
                    <span class="feedback-tag ${tagClass}">${segStatus}</span>
                    <span style="font-size:10px; color:var(--text-secondary)">${seg}</span>
                </div>
                <p class="feedback-text">Accuracy during the ${seg.toLowerCase()} of your take.</p>
            `;
            feedbackList.appendChild(segItem);
        });
        } catch(e) {
            console.error("displayResults crashed:", e);
        }
    }

    function getSupportedMimeType() {
        const types = [
            'audio/webm;codecs=opus',
            'audio/webm',
            'audio/ogg;codecs=opus',
            'audio/ogg',
            'audio/mp4',
        ];
        for (const type of types) {
            if (MediaRecorder.isTypeSupported(type)) {
                console.log("Using mimeType:", type);
                return type;
            }
        }
        console.warn("No preferred mimeType supported, using browser default");
        return '';
    }

    function audioBufferToWav(buffer) {
        const numOfChan = buffer.numberOfChannels;
        const length = buffer.length * numOfChan * 2 + 44;
        const buffer_new = new ArrayBuffer(length);
        const view = new DataView(buffer_new);
        const channels = [];
        let i;
        let sample;
        let offset = 0;
        let pos = 0;

        // write WAVE header
        setUint32(0x46464952);                         // "RIFF"
        setUint32(length - 8);                         // file length - 8
        setUint32(0x45564157);                         // "WAVE"
        setUint32(0x20746d66);                         // "fmt " chunk
        setUint32(16);                                 // length = 16
        setUint16(1);                                  // PCM (uncompressed)
        setUint16(numOfChan);
        setUint32(buffer.sampleRate);
        setUint32(buffer.sampleRate * 2 * numOfChan);  // avg. bytes/sec
        setUint16(numOfChan * 2);                      // block-align
        setUint16(16);                                 // 16-bit (hardcoded)
        setUint32(0x61746164);                         // "data" - chunk
        setUint32(length - pos - 4);                   // chunk length

        // write interleaved data
        for(i = 0; i < buffer.numberOfChannels; i++)
            channels.push(buffer.getChannelData(i));

        while(pos < length) {
            for(i = 0; i < numOfChan; i++) {           // interleave channels
                sample = Math.max(-1, Math.min(1, channels[i][offset])); // clamp
                sample = (sample < 0 ? sample * 0x8000 : sample * 0x7FFF) | 0; // scale to 16-bit signed int
                view.setInt16(pos, sample, true);      // write 16-bit sample
                pos += 2;
            }
            offset++;                                  // next source sample
        }

        return new Blob([buffer_new], {type: 'audio/wav'});

        function setUint16(data) {
            view.setUint16(pos, data, true);
            pos += 2;
        }

        function setUint32(data) {
            view.setUint32(pos, data, true);
            pos += 4;
        }
    }
});
