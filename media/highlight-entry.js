import hljs from 'highlight.js';
window.highlightReaderFence = code => {
  const alias = [...code.classList].find(name => name.startsWith('language-'))?.slice(9);
  const language = alias === 'py3' ? 'python' : alias === 'shell' ? 'sh' : alias;
  if (language && hljs.getLanguage(language)) {
    code.innerHTML = hljs.highlight(code.textContent, {language, ignoreIllegals:true}).value;
  }
};
