const button = document.querySelector('#add');
let count = 0;
button.addEventListener('click', () => {
  button.textContent = String(++count);
});
