#!/usr/bin/env python3
"""
Generate a large, synthetic FreshCart catalog for performance/scalability
testing — supports SRS Section 3.3 (Performance Requirements), specifically:

  - "at least 100,000 SKUs without significant degradation" (TC-PERF-004)
  - supporting data volume for search/filter load (TC-PERF-001)
  - a bulk pool of user accounts to drive concurrency testing (TC-PERF-003)

Deterministic: the same --seed always produces the same dataset, so results
are reproducible across test runs and environments.

Usage:
    python3 generate_performance_dataset.py
    python3 generate_performance_dataset.py --products 250000 --users 5000
    python3 generate_performance_dataset.py --products 10000 --outdir ./small_run

Output (CSV, written to --outdir):
    performance_categories.csv
    performance_products.csv
    performance_users.csv
"""

import argparse
import csv
import os
import random

# ID ranges are offset well clear of the small curated functional dataset
# (categories 1-14, products 1-20, users 1-12) so the two datasets can be
# loaded into the same environment without collision, if ever needed.
CATEGORY_ID_START = 1001
PRODUCT_ID_START = 100001
USER_ID_START = 500001

DEPARTMENTS = {
    "Produce": ["Fresh Fruit", "Fresh Vegetables", "Organic Produce", "Fresh Herbs & Spices", "Salad Kits"],
    "Dairy & Eggs": ["Milk & Cream", "Cheese", "Yogurt", "Eggs", "Butter & Margarine"],
    "Bakery": ["Bread", "Bagels & English Muffins", "Cakes & Pastries", "Tortillas & Flatbreads"],
    "Pantry": ["Pasta & Rice", "Canned Goods", "Condiments & Sauces", "Baking Supplies", "Oils & Vinegars", "Cereal & Breakfast"],
    "Beverages": ["Soft Drinks", "Coffee & Tea", "Juice", "Bottled Water", "Sports & Energy Drinks"],
    "Frozen Foods": ["Frozen Meals", "Frozen Vegetables", "Frozen Desserts", "Frozen Breakfast"],
    "Meat & Seafood": ["Beef", "Poultry", "Pork", "Seafood", "Deli Meats"],
    "Snacks & Candy": ["Chips & Pretzels", "Cookies & Crackers", "Candy & Chocolate", "Nuts & Trail Mix"],
    "Household & Cleaning": ["Laundry", "Paper Products", "Cleaning Supplies", "Trash Bags"],
    "Personal Care": ["Oral Care", "Hair Care", "Skin Care", "Shaving"],
    "Baby & Kids": ["Diapers & Wipes", "Baby Food", "Baby Care"],
    "Pet Supplies": ["Dog Food", "Cat Food", "Pet Treats & Toys"],
}

# Base product nouns, grouped by department so a product's name stays
# semantically consistent with whichever leaf category it's assigned to
# (e.g. "Croissants" only ever lands under Bakery, never under Produce).
# Reused in combination with adjectives/sizes/brands below to generate a
# large, realistic-looking name space per subcategory.
NOUNS_BY_DEPARTMENT = {
    "Produce": [
        "Apples", "Bananas", "Oranges", "Grapes", "Strawberries", "Blueberries", "Spinach", "Carrots",
        "Broccoli", "Bell Peppers", "Tomatoes", "Onions", "Potatoes", "Avocados", "Lettuce", "Cucumbers",
        "Basil", "Cilantro", "Mixed Salad Greens",
    ],
    "Dairy & Eggs": [
        "Milk", "Heavy Cream", "Cheddar Cheese", "Mozzarella", "Greek Yogurt", "Eggs", "Butter",
        "Sour Cream", "Cottage Cheese", "String Cheese",
    ],
    "Bakery": [
        "White Bread", "Whole Wheat Bread", "Bagels", "English Muffins", "Croissants", "Muffins",
        "Tortillas", "Flatbread", "Dinner Rolls", "Birthday Cake", "Danish Pastries",
    ],
    "Pantry": [
        "Spaghetti", "Penne Pasta", "White Rice", "Brown Rice", "Black Beans", "Diced Tomatoes",
        "Ketchup", "Mustard", "Mayonnaise", "Olive Oil", "Balsamic Vinegar", "All-Purpose Flour",
        "Granulated Sugar", "Cornflakes Cereal", "Oatmeal", "Baking Soda", "Vanilla Extract",
    ],
    "Beverages": [
        "Cola", "Lemon-Lime Soda", "Ground Coffee", "Tea Bags", "Orange Juice", "Apple Juice",
        "Bottled Water", "Sparkling Water", "Sports Drink", "Energy Drink",
    ],
    "Frozen Foods": [
        "Frozen Lasagna", "Frozen Pizza", "Frozen Peas", "Frozen Corn", "Ice Cream", "Frozen Waffles",
        "Frozen Burritos", "Frozen Mixed Berries",
    ],
    "Meat & Seafood": [
        "Ground Beef", "Chicken Breast", "Chicken Thighs", "Pork Chops", "Bacon", "Salmon Fillet",
        "Shrimp", "Sliced Turkey", "Sliced Ham", "Beef Steak",
    ],
    "Snacks & Candy": [
        "Potato Chips", "Pretzels", "Chocolate Chip Cookies", "Saltine Crackers", "Gummy Candy",
        "Chocolate Bar", "Mixed Nuts", "Trail Mix", "Popcorn", "Granola Bars",
    ],
    "Household & Cleaning": [
        "Laundry Detergent", "Fabric Softener", "Paper Towels", "Toilet Paper", "All-Purpose Cleaner",
        "Dish Soap", "Trash Bags", "Glass Cleaner", "Sponges",
    ],
    "Personal Care": [
        "Toothpaste", "Toothbrush", "Shampoo", "Conditioner", "Body Wash", "Razors", "Shaving Cream",
        "Deodorant", "Hand Lotion",
    ],
    "Baby & Kids": [
        "Diapers", "Baby Wipes", "Baby Formula", "Baby Food Puree", "Baby Shampoo",
    ],
    "Pet Supplies": [
        "Dry Dog Food", "Wet Dog Food", "Dry Cat Food", "Cat Litter", "Pet Treats", "Dog Toy",
    ],
}

ADJECTIVES = [
    "Organic", "Fresh", "Natural", "Classic", "Premium", "Reduced-Fat", "Gluten-Free", "Low-Sodium",
    "Extra", "Original", "Spicy", "Sweet", "Unsalted", "Whole", "Sliced", "Diced", "Ready-to-Eat",
    "Family Size", "Mini", "Jumbo", "Value Pack", "Unscented", "Sensitive", "No Sugar Added", "100% Pure",
]

SIZES = [
    "(6 oz)", "(8 oz)", "(12 oz)", "(16 oz)", "(1 lb)", "(2 lb bag)", "(3 lb bag)", "(5 lb bag)",
    "(32 oz)", "(64 oz)", "(1 gallon)", "(500 g)", "(750 ml)", "(1 L)", "(6-pack)", "(8-pack)",
    "(12-pack)", "(24-Count)", "(4-pack)", "(2-pack)", "(single)", "(family size)",
]

BRANDS = [
    "FarmFresh", "NatureRipe", "GreenValley", "DairyPure", "Bakehouse", "BrewHouse", "OceanCatch",
    "MediterraFarms", "BubbleUp", "ValuMart", "PurePantry", "HomeStead", "GoldenHarvest", "CrispCo",
    "FreshFields", "SunnyAcres", "RiverRun", "MeadowGold", "CoastalCatch", "HeartlandFarms",
    "PrairieGold", "OrchardBest", "GardenRow", "WholesomeCo", "EverydayValue", "PrimePick", "TrueTaste",
    "SimplyPure", "FarmToTable", "GreenLeaf", "BlueRidge", "CopperKettle", "StoneMill", "WhiteOak",
    "IronGate", "SilverSpoon", "GoldenGrain", "CrystalSprings", "MapleRow", "CedarCreek", "RusticRoots",
    "UrbanHarvest", "NorthStar", "SouthernComfort", "WestwindFarms", "EastGate", "HighPlains",
    "ValleyFresh", "HarborCatch", "SunriseFoods", "TwilightBrands",
]

PRICE_RANGE_BY_DEPARTMENT = {
    "Produce": (0.99, 8.99),
    "Dairy & Eggs": (1.99, 9.99),
    "Bakery": (2.49, 14.99),
    "Pantry": (0.99, 24.99),
    "Beverages": (0.99, 12.99),
    "Frozen Foods": (2.99, 19.99),
    "Meat & Seafood": (3.99, 29.99),
    "Snacks & Candy": (1.49, 9.99),
    "Household & Cleaning": (2.99, 24.99),
    "Personal Care": (1.99, 19.99),
    "Baby & Kids": (3.99, 34.99),
    "Pet Supplies": (2.99, 49.99),
}
CENT_ENDINGS = [0.19, 0.29, 0.49, 0.79, 0.99]


def build_categories():
    """Returns (rows, list_of_leaf_ids_with_department) in insertion order."""
    rows = []
    leaves = []  # (leaf_category_id, department_name)
    next_id = CATEGORY_ID_START
    dept_ids = {}
    for dept in DEPARTMENTS:
        dept_ids[dept] = next_id
        rows.append([next_id, dept, ""])
        next_id += 1
    for dept, subs in DEPARTMENTS.items():
        for sub in subs:
            rows.append([next_id, sub, dept_ids[dept]])
            leaves.append((next_id, dept))
            next_id += 1
    return rows, leaves


def price_for(dept, rng):
    lo, hi = PRICE_RANGE_BY_DEPARTMENT[dept]
    base = rng.uniform(lo, hi)
    cents = rng.choice(CENT_ENDINGS)
    price = int(base) + cents
    return round(max(price, lo), 2)


def build_products(count, leaves, rng):
    rows = []
    n_leaves = len(leaves)
    out_of_stock_rate = 0.04
    for i in range(count):
        pid = PRODUCT_ID_START + i
        leaf_id, dept = leaves[i % n_leaves]  # even spread across categories, then randomized below
        # Shuffle which leaf within the department slice occasionally for more realistic mixing
        if rng.random() < 0.5:
            same_dept_leaves = [l for l in leaves if l[1] == dept]
            leaf_id, dept = rng.choice(same_dept_leaves)

        noun = rng.choice(NOUNS_BY_DEPARTMENT[dept])
        adj = rng.choice(ADJECTIVES)
        size = rng.choice(SIZES)
        brand = rng.choice(BRANDS)
        use_adj = rng.random() < 0.7
        name = f"{adj + ' ' if use_adj else ''}{noun} {size}"
        description = f"{brand} {noun.lower()}{', ' + adj.lower() if use_adj else ''}. Item {pid - PRODUCT_ID_START + 1} of {count}."
        price = price_for(dept, rng)
        inventory = 0 if rng.random() < out_of_stock_rate else rng.randint(1, 800)
        sku = f"SKU-PERF-{pid}"
        rows.append([pid, sku, name, description, price, brand, leaf_id, inventory])
    return rows


def build_users(count, rng):
    rows = []
    for i in range(count):
        uid = USER_ID_START + i
        email = f"loadtest.user{uid}@example.com"
        display_name = f"Load Test User {uid}"
        password_hash = "PLACEHOLDER_HASH_REGENERATE_BEFORE_USE"
        email_verified = "true"
        created_at = "2026-09-01T00:00:00Z"
        rows.append([uid, email, password_hash, display_name, email_verified, created_at])
    return rows


def write_csv(path, header, rows):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


def main():
    ap = argparse.ArgumentParser(description="Generate a large synthetic FreshCart catalog for performance testing.")
    ap.add_argument("--products", type=int, default=100_000, help="Number of products/SKUs to generate (default: 100000)")
    ap.add_argument("--users", type=int, default=2_000, help="Number of bulk load-test user accounts to generate (default: 2000)")
    ap.add_argument("--seed", type=int, default=42, help="Random seed for reproducibility (default: 42)")
    ap.add_argument("--outdir", type=str, default="./out", help="Output directory for CSV files (default: ./out)")
    args = ap.parse_args()

    os.makedirs(args.outdir, exist_ok=True)
    rng = random.Random(args.seed)

    category_rows, leaves = build_categories()
    write_csv(os.path.join(args.outdir, "performance_categories.csv"),
              ["id", "name", "parent_category_id"], category_rows)
    print(f"wrote performance_categories.csv: {len(category_rows)} rows ({len(leaves)} leaf categories)")

    product_rows = build_products(args.products, leaves, rng)
    write_csv(os.path.join(args.outdir, "performance_products.csv"),
              ["id", "sku", "name", "description", "price", "brand", "category_id", "inventory_count"], product_rows)
    print(f"wrote performance_products.csv: {len(product_rows)} rows")

    user_rows = build_users(args.users, rng)
    write_csv(os.path.join(args.outdir, "performance_users.csv"),
              ["id", "email", "password_hash", "display_name", "email_verified", "created_at"], user_rows)
    print(f"wrote performance_users.csv: {len(user_rows)} rows")

    print(f"\nDone. Files written to: {os.path.abspath(args.outdir)}")


if __name__ == "__main__":
    main()
