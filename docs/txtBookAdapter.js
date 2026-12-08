/**
 * TXT 파일을 EwbEngine이 직접 열 수 있는 사전 파싱 Book 객체로 변환하는 데모 어댑터
 * - ewb-js 코어 수정 없이 pre-parsed Book 계약을 활용
 * - UTF-8 우선 디코딩 후 실패 시 EUC-KR(CP949) 자동 폴백
 * - 대용량 TXT에서도 triple 슬롯 0ms 전환이 동작하도록 챕터 분할
 * 파일 경로: docs/txtBookAdapter.js
 */

const CHAPTER_HEADING_RE = /^(?:제\s*\d+\s*[장화편절부회]|Chapter\s+\d+|Part\s+\d+|프롤로그|에필로그|Prologue|Epilogue)\b/i;
const MAX_PARAGRAPHS_PER_SECTION = 140;
const MAX_CHARS_PER_SECTION = 15000;
const MIN_CHARS_BEFORE_HEADING_SPLIT = 800;

/**
 * HTML 특수 문자를 안전하게 이스케이프합니다.
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str = '') {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * 바이트 배열을 UTF-8(우선) 또는 EUC-KR(폴백)로 디코딩합니다.
 * @param {ArrayBuffer} buffer
 * @returns {string}
 */
function decodeTextBuffer(buffer) {
    const bytes = new Uint8Array(buffer);
    let text = '';

    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (utf8Err) {
        try {
            text = new TextDecoder('euc-kr').decode(bytes);
        } catch (eucKrErr) {
            text = new TextDecoder('utf-8').decode(bytes);
        }
    }

    return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/**
 * 줄 배열을 적절한 크기의 챕터 청크로 분할합니다.
 * @param {string[]} lines
 * @returns {Array<{ title: string, lines: string[] }>}
 */
function splitLinesIntoChapters(lines) {
    const chapters = [];
    let currentLines = [];
    let currentChars = 0;
    let currentTitle = '본문 1';

    const flush = () => {
        if (currentLines.length === 0) return;
        chapters.push({
            title: currentTitle,
            lines: currentLines
        });
        currentLines = [];
        currentChars = 0;
        currentTitle = `본문 ${chapters.length + 1}`;
    };

    for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        const isHeading = trimmed.length > 0 && trimmed.length <= 60 && CHAPTER_HEADING_RE.test(trimmed);

        if (isHeading && (currentChars >= MIN_CHARS_BEFORE_HEADING_SPLIT || currentLines.length >= 10)) {
            flush();
            currentTitle = trimmed;
        } else if (
            currentLines.length >= MAX_PARAGRAPHS_PER_SECTION ||
            currentChars >= MAX_CHARS_PER_SECTION
        ) {
            flush();
            if (isHeading) currentTitle = trimmed;
        } else if (chapters.length === 0 && currentLines.length === 0 && isHeading) {
            currentTitle = trimmed;
        }

        currentLines.push(rawLine);
        currentChars += rawLine.length + 1;
    }

    flush();

    if (chapters.length === 0) {
        chapters.push({
            title: '본문 1',
            lines: ['(내용이 비어 있는 텍스트 파일입니다.)']
        });
    }

    return chapters;
}

/**
 * 단일 챕터의 줄 목록을 EWB 표준 HTML5 문서 문자열로 조립합니다.
 * @param {string} title
 * @param {string[]} lines
 * @returns {string}
 */
function buildChapterHtml(title, lines) {
    const bodyHtml = lines
        .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return '<p class="txt-blank">&nbsp;</p>';
            return `<p>${escapeHtml(line)}</p>`;
        })
        .join('\n');

    return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
  <style>
    p { margin: 0 0 0.65em 0; white-space: pre-wrap; }
    p.txt-blank { margin: 0 0 0.5em 0; }
  </style>
</head>
<body>
  ${bodyHtml}
</body>
</html>`;
}

/**
 * File/Blob 형태의 `.txt` 파일을 EwbEngine용 Book 객체로 변환합니다.
 * @param {File} file
 * @returns {Promise<Object>}
 */
export async function createTxtBookFromFile(file) {
    if (!file || typeof file.arrayBuffer !== 'function') {
        throw new Error('유효한 TXT 파일이 아닙니다.');
    }

    const buffer = await file.arrayBuffer();
    const rawText = decodeTextBuffer(buffer);
    const lines = rawText.split('\n');
    const chunks = splitLinesIntoChapters(lines);
    const fileTitle = (file.name || '텍스트 문서').replace(/\.txt$/i, '');

    const sections = chunks.map((chunk, index) => {
        const href = `txt-section-${index}.html`;
        const id = `txt-sec-${index}`;
        const loadHtml = async () => buildChapterHtml(chunk.title, chunk.lines);

        return {
            index,
            id,
            idref: id,
            href,
            mediaType: 'text/html',
            linear: true,
            cfiBase: `/6/${(index + 1) * 2}`,
            loadHtml,
            loadResolvedHtml: loadHtml,
            load: loadHtml,
            createURI: () => href
        };
    });

    const toc = chunks.map((chunk, index) => ({
        label: chunk.title,
        href: sections[index].href,
        subitems: []
    }));

    return {
        isEwbBook: true,
        isTxtBook: true,
        metadata: {
            title: fileTitle,
            author: 'TXT Local File',
            language: 'ko',
            publisher: '',
            description: 'Browser-converted TXT document',
            identifier: `txt:${file.name || 'local'}`,
            direction: 'ltr'
        },
        sections,
        toc,
        landmarks: [],
        coverHref: null,
        getCover: async () => null,
        resolveHref: (rawHref) => {
            if (!rawHref) return null;
            const [pathPart, anchor] = String(rawHref).split('#');
            const idx = sections.findIndex((s) => s.href === pathPart);
            if (idx < 0) return null;
            return { index: idx, anchor: anchor || null, href: sections[idx].href };
        },
        dispose: () => {}
    };
}