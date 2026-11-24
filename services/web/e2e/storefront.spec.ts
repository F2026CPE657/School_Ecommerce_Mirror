import { expect, test, TEST_USER } from './fake-backend.ts';

// Basic end-to-end checks of the storefront in a real browser: browsing and
// searching (FR-2.1), adding to the cart (FR-3.1, FR-3.4) and signing in
// (FR-1.7). The backend is faked (see fake-backend.ts); these tests are about
// the page, not the services.

test.describe('browsing', () => {
  test('opens on the whole catalog', async ({ page }) => {
    await page.goto('/');

    await expect(page).toHaveTitle('FreshCart');
    await expect(page.getByRole('button', { name: 'FreshCart home' })).toBeVisible();
    await expect(page.getByText('All 11 products')).toBeVisible();
    await expect(page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) })).toHaveCount(11);
  });

  test('searching narrows the results', async ({ page }) => {
    await page.goto('/');

    // Not a category or brand name, so it searches product names and descriptions.
    await page.getByRole('searchbox', { name: 'Search products' }).fill('banana');
    await page.getByRole('button', { name: 'Search' }).click();

    await expect(page.getByText('2 products for “banana”')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Organic Bananas' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Banana Nut Muffins' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Whole Milk' })).toBeHidden();
  });

  test('searching for a category name shows that category', async ({ page }) => {
    await page.goto('/');

    await page.getByRole('searchbox', { name: 'Search products' }).fill('milk');
    await page.getByRole('button', { name: 'Search' }).click();

    await expect(page.getByText('2 products in Milk')).toBeVisible();
    await expect(page.getByText('Showing the Milk category.')).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Milk' })).toBeChecked();
    await expect(page.getByRole('heading', { name: 'Whole Milk' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Oat Milk' })).toBeVisible();
  });

  test('a search with no matches says so', async ({ page }) => {
    await page.goto('/');

    await page.getByRole('searchbox', { name: 'Search products' }).fill('caviar');
    await page.keyboard.press('Enter');

    await expect(page.getByText('No products match “caviar”.')).toBeVisible();
  });

  test('out-of-stock products cannot be added', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('button', { name: 'Add Strawberries to cart' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Add Whole Milk to cart' })).toBeEnabled();
  });

  test('shows an error when search is unavailable', async ({ page, backend }) => {
    backend.failSearch();
    await page.goto('/');

    await expect(page.getByRole('alert')).toContainText("Couldn't load products: Product search is down");
  });
});

test.describe('cart', () => {
  test('adding products updates the badge and the cart page', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Cart, 0 items' })).toBeVisible();

    await page.getByRole('button', { name: 'Add Whole Milk to cart' }).click();
    await expect(page.getByRole('button', { name: 'Cart, 1 item' })).toBeVisible();
    // Once in the cart, the card's button becomes a − 1 + stepper.
    await page.getByRole('button', { name: 'Add one more Whole Milk' }).click();
    await expect(page.getByRole('group', { name: 'Whole Milk in cart' })).toContainText('2');
    await page.getByRole('button', { name: 'Add Sourdough Bread to cart' }).click();
    await expect(page.getByRole('button', { name: 'Cart, 3 items' })).toBeVisible();

    await page.getByRole('button', { name: 'Cart, 3 items' }).click();

    await expect(page.getByRole('heading', { name: 'Your cart' })).toBeVisible();
    await expect(page.getByRole('spinbutton', { name: 'Whole Milk quantity' })).toHaveValue('2');
    await expect(page.getByRole('spinbutton', { name: 'Sourdough Bread quantity' })).toHaveValue('1');
    // 2 × $3.49 + $5.99
    await expect(page.getByRole('complementary', { name: 'Order summary' })).toContainText('Subtotal (3 items)$12.97');
  });

  test("the card's − button takes one away, then removes it", async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Add Oat Milk to cart' }).click();
    await page.getByRole('button', { name: 'Add one more Oat Milk' }).click();
    await expect(page.getByRole('button', { name: 'Cart, 2 items' })).toBeVisible();

    await page.getByRole('button', { name: 'Remove one Oat Milk' }).click();
    await expect(page.getByRole('group', { name: 'Oat Milk in cart' })).toContainText('1');
    await expect(page.getByRole('button', { name: 'Cart, 1 item' })).toBeVisible();

    // At 1, the − button removes the product and the card goes back to "Add to cart".
    await page.getByRole('button', { name: 'Remove Oat Milk from cart' }).click();
    await expect(page.getByRole('button', { name: 'Add Oat Milk to cart' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cart, 0 items' })).toBeVisible();
  });

  test('an empty cart offers to start shopping', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Cart, 0 items' }).click();

    await expect(page.getByText('Your cart is empty.')).toBeVisible();
    await page.getByRole('button', { name: 'Start shopping' }).click();
    await expect(page.getByRole('searchbox', { name: 'Search products' })).toBeVisible();
  });
});

test.describe('signing in', () => {
  test('with the right password greets the user', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in' }).click();

    await page.getByLabel('Email').fill(TEST_USER.email);
    await page.getByLabel('Password').fill(TEST_USER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.getByText(`Hi, ${TEST_USER.displayName}`)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  });

  test('with the wrong password shows an error', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in' }).click();

    await page.getByLabel('Email').fill(TEST_USER.email);
    await page.getByLabel('Password').fill('not-the-password');
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.getByRole('alert')).toHaveText('Incorrect email or password.');
    await expect(page.getByLabel('Password')).toHaveValue('');
  });
});
