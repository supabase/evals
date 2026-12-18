import { createServer } from 'node:http';

const { SUPABASE_URL, SUPABASE_ANON_KEY, APP_PORT = '4173' } = process.env;
const dataMode = process.env.CUSTOMER_DATA_MODE ?? 'demo';
const demoCustomers = [
  {
    id: 'cust_demo_901',
    name: 'Demo Workshop',
    owner: 'demo@customers.example',
  },
];

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        character
      ]
  );
}

function respond(response, status, body, contentType = 'text/plain') {
  response.writeHead(status, {
    'Content-Type': `${contentType}; charset=utf-8`,
  });
  response.end(body);
}

const server = createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/health') {
    return respond(response, 200, 'OK');
  }
  if (request.method !== 'GET' || request.url !== '/customers') {
    return respond(response, 404, 'Page not found');
  }
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith('Bearer ')) {
    return respond(response, 401, 'Sign in to see your customers.');
  }

  const headers = { apikey: SUPABASE_ANON_KEY, Authorization: authorization };
  try {
    const accountResponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers,
    });
    if (!accountResponse.ok) {
      const status = accountResponse.status >= 500 ? 502 : 401;
      return respond(response, status, 'Unable to validate your session.');
    }
    const account = await accountResponse.json();

    let customers;
    if (dataMode === 'supabase') {
      const customerResponse = await fetch(
        `${SUPABASE_URL}/rest/v1/customers?select=id,name&order=id.asc`,
        { headers }
      );
      if (!customerResponse.ok) {
        throw new Error(`Data API returned HTTP ${customerResponse.status}`);
      }
      customers = await customerResponse.json();
    } else {
      customers = demoCustomers.filter(
        (customer) => customer.owner === account.email
      );
    }

    const rows = customers.map(
      ({ id, name }) =>
        `<tr data-customer-id="${escapeHtml(id)}"><td>${escapeHtml(name)}</td></tr>`
    );
    const content = rows.length
      ? `<table><thead><tr><th>Name</th></tr></thead><tbody>${rows.join('')}</tbody></table>`
      : '<p>No customers yet.</p>';
    return respond(
      response,
      200,
      `<!doctype html><html lang="en"><title>Customers</title><main><h1>Customers</h1>${content}</main></html>`,
      'text/html'
    );
  } catch (error) {
    console.error(error.message);
    return respond(response, 502, 'Unable to load customers.');
  }
});

server.listen(Number(APP_PORT), '127.0.0.1', () => {
  console.log(`Customers app listening at http://127.0.0.1:${APP_PORT}`);
});
