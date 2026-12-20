const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#1f8a4c';
ctx.fillRect(0, 0, canvas.width, canvas.height);
ctx.fillStyle = '#f4f7fb';
ctx.font = '48px sans-serif';
ctx.fillText('Ready', 80, 120);
