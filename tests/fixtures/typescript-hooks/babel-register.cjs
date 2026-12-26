require('@babel/register')({ extensions: ['.ts', '.js'] });
if (require.main === module) require('./app.ts');
