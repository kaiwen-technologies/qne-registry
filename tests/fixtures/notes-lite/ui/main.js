const note = document.querySelector('textarea');
note.addEventListener('input', () => {
  note.rows = Math.max(2, note.value.split('\n').length);
});
