const version = (name) => require(`./node_modules/${name}/package.json`).version;
console.log(['vite', 'lightningcss', 'tailwindcss', '@tailwindcss/oxide'].map(version).join(' '));
