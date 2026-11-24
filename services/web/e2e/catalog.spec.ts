import type { Page } from '@playwright/test';

import { expect, test } from './fake-backend.ts';

// The catalog's browsing tools in a real browser: filters (FR-2.3, FR-2.4),
// sort order, and the product details pop-up (FR-2.5). The fake backend
// answers with the sample catalog in src/api.ts (STUB_PRODUCTS), so the
// expected products below come from there.

/** The product cards' names, in the order shown. */
function productNames(page: Page) {
  return page.getByRole('main').getByRole('listitem').getByRole('heading', { level: 2 });
}

async function openFilters(page: Page) {
  await page.goto('/');
  await expect(page.getByText('All 11 products')).toBeVisible();
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Filters' })).toBeVisible();
}

test.describe('filters', () => {
  test('a category shows only its products, subcategories included', async ({ page }) => {
    await openFilters(page);

    // Dairy has no products of its own; they're all in Milk and Cheese.
    await page.getByRole('radio', { name: 'Dairy' }).check();

    await expect(productNames(page)).toHaveText(['Fresh Mozzarella', 'Oat Milk', 'Sharp Cheddar Cheese', 'Whole Milk']);
  });

  test('removing a filter chip shows everything again', async ({ page }) => {
    await openFilters(page);
    await page.getByRole('radio', { name: 'Bakery' }).check();
    await expect(productNames(page)).toHaveCount(2);

    await page.getByRole('button', { name: 'Remove filter: Bakery' }).click();

    await expect(productNames(page)).toHaveCount(11);
    await expect(page.getByRole('button', { name: 'Remove filter: Bakery' })).toBeHidden();
  });

  test('a price preset limits the price', async ({ page }) => {
    await openFilters(page);

    await page.getByRole('button', { name: 'Under $2', exact: true }).click();

    await expect(productNames(page)).toHaveText(['Baby Carrots', 'Broccoli Crowns', 'Organic Bananas']);
    await expect(page.getByRole('button', { name: 'Under $2', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });

  test('a typed price range is applied', async ({ page }) => {
    await openFilters(page);

    await page.getByRole('textbox', { name: 'Minimum price' }).fill('4.50');
    await page.getByRole('textbox', { name: 'Maximum price' }).fill('6');
    await page.getByRole('button', { name: 'Apply' }).click();

    await expect(productNames(page)).toHaveText(['Fresh Mozzarella', 'Sharp Cheddar Cheese', 'Sourdough Bread']);
    await expect(page.getByRole('button', { name: 'Remove filter: $4.50 – $6' })).toBeVisible();
  });

  test('a minimum above the maximum is refused', async ({ page }) => {
    await openFilters(page);

    await page.getByRole('textbox', { name: 'Minimum price' }).fill('5');
    await page.getByRole('textbox', { name: 'Maximum price' }).fill('2');
    await page.getByRole('button', { name: 'Apply' }).click();

    await expect(page.getByRole('alert')).toHaveText('The minimum must not be more than the maximum.');
    await expect(productNames(page)).toHaveCount(11);
  });

  test('a brand shows only that brand', async ({ page }) => {
    await openFilters(page);

    await page.getByRole('combobox', { name: 'Brand' }).selectOption('CityBakery');

    await expect(productNames(page)).toHaveText(['Banana Nut Muffins', 'Sourdough Bread']);
  });

  test('"Reset filters" clears every filter', async ({ page }) => {
    await openFilters(page);
    await page.getByRole('radio', { name: 'Produce' }).check();
    await page.getByRole('button', { name: 'Under $2', exact: true }).click();
    await expect(productNames(page)).toHaveCount(3);

    await page.getByRole('button', { name: 'Reset filters' }).click();

    await expect(productNames(page)).toHaveCount(11);
  });
});

test.describe('sorting', () => {
  test('by price, high to low and low to high', async ({ page }) => {
    await page.goto('/');
    const sort = page.getByRole('combobox', { name: 'Sort by' });

    await sort.selectOption({ label: 'Price: high to low' });
    await expect(productNames(page).first()).toHaveText('Banana Nut Muffins'); // $6.49
    await expect(productNames(page).last()).toHaveText('Organic Bananas'); // $0.69

    await sort.selectOption({ label: 'Price: low to high' });
    await expect(productNames(page).first()).toHaveText('Organic Bananas');
    await expect(productNames(page).last()).toHaveText('Banana Nut Muffins');
  });

  test('by name, Z to A', async ({ page }) => {
    await page.goto('/');

    await page.getByRole('combobox', { name: 'Sort by' }).selectOption({ label: 'Name: Z to A' });

    await expect(productNames(page).first()).toHaveText('Whole Milk');
    await expect(productNames(page).last()).toHaveText('Baby Carrots');
  });
});

test.describe('product details pop-up', () => {
  test("opens from the product's name and shows its details", async ({ page }) => {
    await page.goto('/');

    await page.getByRole('button', { name: 'Whole Milk', exact: true }).click();

    const dialog = page.getByRole('dialog', { name: 'Whole Milk' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('One gallon of vitamin D whole milk.');
    await expect(dialog).toContainText('$3.49');
    // Category, brand, product code.
    await expect(dialog.getByRole('definition')).toHaveText(['Milk', 'DairyPure', 'PRD-0006']);
  });

  test('closes with the × button and with Escape', async ({ page }) => {
    await page.goto('/');
    const open = page.getByRole('button', { name: 'Oat Milk', exact: true });
    const dialog = page.getByRole('dialog');

    await open.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    await open.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('can add the product to the cart', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Sourdough Bread', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Sourdough Bread' });

    await dialog.getByRole('button', { name: 'Add Sourdough Bread to cart' }).click();

    await expect(dialog.getByRole('group', { name: 'Sourdough Bread in cart' })).toContainText('1');
    await expect(page.getByRole('button', { name: 'Cart, 1 item' })).toBeVisible();
  });

  test('an out-of-stock product cannot be added', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Strawberries', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Strawberries' });

    await expect(dialog).toContainText('Out of stock');
    await expect(dialog.getByRole('button', { name: 'Add Strawberries to cart' })).toBeDisabled();
  });
});
