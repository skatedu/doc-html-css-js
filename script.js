const DATABASE_NAME = "facturacion-inventario";
const DATABASE_VERSION = 1;
const LEGACY_STORAGE_KEY = "facturacion-inventario-v1";
const METADATA_KEY = "metadata";
const productForm = document.querySelector("#product-form");
const productNameInput = document.querySelector("#product-name");
const productPriceInput = document.querySelector("#product-price");
const productStockInput = document.querySelector("#product-stock");
const inventoryRows = document.querySelector("#inventory-rows");
const inventoryEmpty = document.querySelector("#inventory-empty");
const productCount = document.querySelector("#product-count");
const productSelect = document.querySelector("#invoice-product");
const quantityInput = document.querySelector("#invoice-quantity");
const itemForm = document.querySelector("#item-form");
const invoiceRows = document.querySelector("#invoice-rows");
const invoiceEmpty = document.querySelector("#invoice-empty");
const taxRateInput = document.querySelector("#tax-rate");
const bcvRateInput = document.querySelector("#bcv-rate");
const customerNameInput = document.querySelector("#customer-name");
const statusMessage = document.querySelector("#status-message");
const issueInvoiceButton = document.querySelector("#issue-invoice");
const issuedInvoice = document.querySelector("#issued-invoice");

let database;
let appReady = false;
let invoiceItems = [];
let state = { products: [], invoiceNumber: 0, lastInvoice: null };

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("Falló una operación con la base de datos."));
    });
}

function openDatabase() {
    return new Promise((resolve, reject) => {
        if (!("indexedDB" in window)) {
            reject(new Error("Este navegador no permite usar IndexedDB."));
            return;
        }

        const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains("products")) {
                db.createObjectStore("products", { keyPath: "id" });
            }
            if (!db.objectStoreNames.contains("invoices")) {
                db.createObjectStore("invoices", { keyPath: "number" });
            }
            if (!db.objectStoreNames.contains("settings")) {
                db.createObjectStore("settings", { keyPath: "key" });
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("No se pudo abrir la base de datos."));
        request.onblocked = () => reject(new Error("La base de datos está bloqueada por otra pestaña. Cierra las demás pestañas de esta aplicación y vuelve a intentarlo."));
    });
}

function readLegacyState() {
    let saved;
    try {
        saved = localStorage.getItem(LEGACY_STORAGE_KEY);
    } catch (error) {
        throw new Error("No se pudieron leer los datos anteriores del navegador.", { cause: error });
    }

    if (!saved) {
        return { products: [], invoiceNumber: 0, lastInvoice: null };
    }

    const legacy = JSON.parse(saved);
    const validProducts = Array.isArray(legacy.products)
        && legacy.products.every((product) =>
            typeof product.id === "string"
            && typeof product.name === "string"
            && Number.isFinite(product.price)
            && product.price > 0
            && Number.isInteger(product.stock)
            && product.stock >= 0);

    if (!validProducts || !Number.isInteger(legacy.invoiceNumber) || legacy.invoiceNumber < 0) {
        throw new Error("Los datos guardados anteriormente no tienen un formato válido; no se modificaron.");
    }

    return {
        products: legacy.products,
        invoiceNumber: legacy.invoiceNumber,
        lastInvoice: legacy.lastInvoice ?? null,
    };
}

function initializeDatabase(db) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(["products", "invoices", "settings"], "readwrite");
        const products = transaction.objectStore("products");
        const invoices = transaction.objectStore("invoices");
        const settings = transaction.objectStore("settings");
        let failure;

        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(failure ?? transaction.error ?? new Error("No se pudo inicializar la base de datos."));
        transaction.onerror = () => {
            failure ??= transaction.error ?? new Error("No se pudo inicializar la base de datos.");
        };

        const metadataRequest = settings.get(METADATA_KEY);
        metadataRequest.onsuccess = () => {
            if (metadataRequest.result?.initialized) {
                return;
            }

            try {
                const legacy = readLegacyState();
                for (const product of legacy.products) {
                    products.put(product);
                }
                if (legacy.lastInvoice) {
                    invoices.put(legacy.lastInvoice);
                }
                settings.put({
                    key: METADATA_KEY,
                    initialized: true,
                    invoiceNumber: legacy.invoiceNumber,
                    lastInvoice: legacy.lastInvoice,
                });
            } catch (error) {
                failure = error;
                transaction.abort();
            }
        };
        metadataRequest.onerror = () => {
            failure = metadataRequest.error ?? new Error("No se pudo leer la configuración de la base de datos.");
            transaction.abort();
        };
    });
}

function loadStateFromDatabase(db) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(["products", "settings"], "readonly");
        const productsRequest = transaction.objectStore("products").getAll();
        const metadataRequest = transaction.objectStore("settings").get(METADATA_KEY);
        let loadedProducts;
        let metadata;

        productsRequest.onsuccess = () => {
            loadedProducts = productsRequest.result;
        };
        metadataRequest.onsuccess = () => {
            metadata = metadataRequest.result;
        };
        transaction.oncomplete = () => {
            if (!metadata?.initialized) {
                reject(new Error("La base de datos no se inicializó correctamente."));
                return;
            }
            resolve({
                products: loadedProducts,
                invoiceNumber: metadata.invoiceNumber,
                lastInvoice: metadata.lastInvoice ?? null,
            });
        };
        transaction.onabort = () => reject(transaction.error ?? new Error("No se pudieron cargar los datos de la base de datos."));
        transaction.onerror = () => reject(transaction.error ?? new Error("No se pudieron cargar los datos de la base de datos."));
    });
}

function setAppReady(ready) {
    appReady = ready;
    for (const control of document.querySelectorAll(".app input, .app select, .app button")) {
        if (control.id !== "print-invoice") {
            control.disabled = !ready;
        }
    }
}

function setStatus(message, isSuccess = false) {
    statusMessage.textContent = message;
    statusMessage.classList.toggle("success", isSuccess);
}

function formatMoney(cents) {
    return `$${(cents / 100).toLocaleString("es", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;
}

function formatBolivares(centimos) {
    return `Bs ${(centimos / 100).toLocaleString("es", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;
}

function getProduct(productId) {
    return state.products.find((product) => product.id === productId);
}

function getSubtotalCents(items) {
    return items.reduce((sum, item) => {
        const product = getProduct(item.productId);
        return sum + (product ? Math.round(product.price * 100) * item.quantity : 0);
    }, 0);
}

function renderInventory() {
    inventoryRows.replaceChildren();

    for (const product of state.products) {
        const row = document.createElement("tr");
        const nameCell = document.createElement("td");
        const priceCell = document.createElement("td");
        const stockCell = document.createElement("td");
        const actionCell = document.createElement("td");
        const removeButton = document.createElement("button");

        nameCell.textContent = product.name;
        priceCell.textContent = formatMoney(Math.round(product.price * 100));
        stockCell.textContent = String(product.stock);
        removeButton.type = "button";
        removeButton.className = "text-button";
        removeButton.textContent = "Eliminar";
        removeButton.disabled = !appReady;
        removeButton.setAttribute("aria-label", `Eliminar ${product.name} del inventario`);
        removeButton.addEventListener("click", () => removeProduct(product.id));

        actionCell.append(removeButton);
        row.append(nameCell, priceCell, stockCell, actionCell);
        inventoryRows.append(row);
    }

    inventoryEmpty.hidden = state.products.length > 0;
    productCount.textContent = `${state.products.length} ${state.products.length === 1 ? "producto" : "productos"}`;
    renderProductOptions();
}

function renderProductOptions() {
    const selectedId = productSelect.value;
    productSelect.replaceChildren(new Option("Selecciona un producto", ""));

    for (const product of state.products) {
        if (product.stock === 0) {
            continue;
        }

        const option = new Option(`${product.name} — ${formatMoney(Math.round(product.price * 100))} (${product.stock} disponibles)`, product.id);
        productSelect.add(option);
    }

    if (state.products.some((product) => product.id === selectedId && product.stock > 0)) {
        productSelect.value = selectedId;
    }

    productSelect.disabled = !appReady || productSelect.options.length === 1;
    itemForm.querySelector("button").disabled = !appReady || productSelect.options.length === 1;
}

function renderInvoiceDraft() {
    invoiceRows.replaceChildren();

    for (const item of invoiceItems) {
        const product = getProduct(item.productId);
        if (!product) {
            continue;
        }

        const row = document.createElement("tr");
        const nameCell = document.createElement("td");
        const priceCell = document.createElement("td");
        const quantityCell = document.createElement("td");
        const amountCell = document.createElement("td");
        const actionCell = document.createElement("td");
        const removeButton = document.createElement("button");

        nameCell.textContent = product.name;
        priceCell.textContent = formatMoney(Math.round(product.price * 100));
        quantityCell.textContent = String(item.quantity);
        amountCell.textContent = formatMoney(Math.round(product.price * 100) * item.quantity);
        removeButton.type = "button";
        removeButton.className = "text-button";
        removeButton.textContent = "Quitar";
        removeButton.disabled = !appReady;
        removeButton.setAttribute("aria-label", `Quitar ${product.name} de la factura`);
        removeButton.addEventListener("click", () => removeInvoiceItem(item.productId));

        actionCell.append(removeButton);
        row.append(nameCell, priceCell, quantityCell, amountCell, actionCell);
        invoiceRows.append(row);
    }

    invoiceEmpty.hidden = invoiceItems.length > 0;

    const subtotalCents = getSubtotalCents(invoiceItems);
    const taxRate = taxRateInput.valueAsNumber;
    const validTaxRate = Number.isFinite(taxRate) && taxRate >= 0 && taxRate <= 100;
    const bcvRate = bcvRateInput.valueAsNumber;
    const validBcvRate = Number.isFinite(bcvRate) && bcvRate > 0;
    const taxCents = validTaxRate ? Math.round(subtotalCents * taxRate / 100) : 0;
    const totalCents = subtotalCents + taxCents;

    document.querySelector("#subtotal").textContent = formatMoney(subtotalCents);
    document.querySelector("#tax-amount").textContent = validTaxRate ? formatMoney(taxCents) : "—";
    document.querySelector("#total").textContent = validTaxRate ? formatMoney(totalCents) : "—";
    document.querySelector("#total-bs").textContent = validBcvRate
        ? formatBolivares(Math.round(totalCents * bcvRate))
        : "Ingresa la tasa BCV";
    issueInvoiceButton.disabled = !appReady || invoiceItems.length === 0 || !validTaxRate || !validBcvRate;
    taxRateInput.setAttribute("aria-invalid", String(!validTaxRate));
    bcvRateInput.setAttribute("aria-invalid", String(!validBcvRate));
}

function removeInvoiceItem(productId) {
    invoiceItems = invoiceItems.filter((item) => item.productId !== productId);
    renderInvoiceDraft();
}

async function removeProduct(productId) {
    if (invoiceItems.some((item) => item.productId === productId)) {
        setStatus("Quita el producto de la factura antes de eliminarlo del inventario.");
        return;
    }

    try {
        const transaction = database.transaction("products", "readwrite");
        transaction.objectStore("products").delete(productId);
        await transactionDone(transaction);
        state.products = state.products.filter((product) => product.id !== productId);
        renderInventory();
        setStatus("Producto eliminado del inventario.", true);
    } catch (error) {
        console.error("No se pudo eliminar el producto:", error);
        setStatus("No se pudo eliminar el producto de la base de datos.");
    }
}

function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error ?? new Error("La transacción de la base de datos fue cancelada."));
        transaction.onerror = () => reject(transaction.error ?? new Error("Falló la transacción de la base de datos."));
    });
}

function renderIssuedInvoice(invoice) {
    if (!invoice || !Array.isArray(invoice.items)) {
        issuedInvoice.hidden = true;
        return;
    }

    issuedInvoice.hidden = false;
    const details = document.querySelector("#issued-details");
    const date = new Date(invoice.createdAt);
    const readableDate = Number.isNaN(date.getTime()) ? "" : date.toLocaleString("es");
    details.replaceChildren();

    const number = document.createElement("span");
    number.textContent = `Factura: ${invoice.number}`;
    details.append(number);

    if (invoice.customer) {
        const customer = document.createElement("span");
        customer.textContent = `Cliente: ${invoice.customer}`;
        details.append(customer);
    }

    if (readableDate) {
        const dateLabel = document.createElement("span");
        dateLabel.textContent = `Fecha: ${readableDate}`;
        details.append(dateLabel);
    }

    const rows = document.querySelector("#issued-rows");
    rows.replaceChildren();

    for (const item of invoice.items) {
        const row = document.createElement("tr");
        for (const value of [
            item.name,
            formatMoney(item.unitPriceCents),
            String(item.quantity),
            formatMoney(item.unitPriceCents * item.quantity),
        ]) {
            const cell = document.createElement("td");
            cell.textContent = value;
            row.append(cell);
        }
        rows.append(row);
    }

    document.querySelector("#issued-subtotal").textContent = formatMoney(invoice.subtotalCents);
    document.querySelector("#issued-tax").textContent = formatMoney(invoice.taxCents);
    document.querySelector("#issued-total").textContent = formatMoney(invoice.totalCents);
    const bcvRateRow = document.querySelector("#issued-bcv-rate-row");
    const hasBcvRate = Number.isFinite(invoice.bcvRate) && invoice.bcvRate > 0;
    bcvRateRow.hidden = !hasBcvRate;
    document.querySelector("#issued-bcv-rate").textContent = hasBcvRate
        ? `Bs ${invoice.bcvRate.toLocaleString("es", { minimumFractionDigits: 2, maximumFractionDigits: 4 })} por USD`
        : "";
    document.querySelector("#issued-total-bs").textContent = hasBcvRate
        ? formatBolivares(invoice.totalBsCents ?? Math.round(invoice.totalCents * invoice.bcvRate))
        : "—";
}

productForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const name = productNameInput.value.trim();
    const price = productPriceInput.valueAsNumber;
    const stock = productStockInput.valueAsNumber;

    if (!name || !Number.isFinite(price) || price <= 0 || !Number.isInteger(stock) || stock < 0) {
        setStatus("Ingresa un nombre, un precio mayor que cero y existencias enteras.");
        return;
    }

    const id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random()}`;
    const product = { id, name, price: Math.round(price * 100) / 100, stock };

    try {
        const transaction = database.transaction("products", "readwrite");
        transaction.objectStore("products").add(product);
        await transactionDone(transaction);
        state.products.push(product);
        productForm.reset();
        renderInventory();
        setStatus("Producto agregado al inventario.", true);
    } catch (error) {
        console.error("No se pudo agregar el producto:", error);
        setStatus("No se pudo guardar el producto en la base de datos.");
    }
});

itemForm.addEventListener("submit", (event) => {
    event.preventDefault();

    const product = getProduct(productSelect.value);
    const quantity = quantityInput.valueAsNumber;

    if (!product || !Number.isInteger(quantity) || quantity < 1) {
        setStatus("Selecciona un producto y una cantidad entera mayor que cero.");
        return;
    }

    const existingItem = invoiceItems.find((item) => item.productId === product.id);
    const quantityAlreadyAdded = existingItem ? existingItem.quantity : 0;
    if (quantity > product.stock - quantityAlreadyAdded) {
        setStatus(`No hay suficientes existencias de ${product.name}. Disponibles: ${product.stock - quantityAlreadyAdded}.`);
        return;
    }

    if (existingItem) {
        existingItem.quantity += quantity;
    } else {
        invoiceItems.push({ productId: product.id, quantity });
    }

    quantityInput.value = "1";
    renderInvoiceDraft();
    setStatus("");
});

taxRateInput.addEventListener("input", renderInvoiceDraft);
bcvRateInput.addEventListener("input", renderInvoiceDraft);

async function issueInvoice() {
    if (invoiceItems.length === 0) {
        setStatus("Agrega al menos un producto antes de emitir la factura.");
        return;
    }

    const taxRate = taxRateInput.valueAsNumber;
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
        setStatus("El IVA debe ser un porcentaje entre 0 y 100.");
        renderInvoiceDraft();
        return;
    }

    const bcvRate = bcvRateInput.valueAsNumber;
    if (!Number.isFinite(bcvRate) || bcvRate <= 0) {
        setStatus("Ingresa una tasa BCV mayor que cero en bolívares por dólar.");
        renderInvoiceDraft();
        return;
    }

    issueInvoiceButton.disabled = true;
    const transaction = database.transaction(["products", "invoices", "settings"], "readwrite");
    const productStore = transaction.objectStore("products");
    const invoiceStore = transaction.objectStore("invoices");
    const settingsStore = transaction.objectStore("settings");
    const productRequest = productStore.getAll();
    const metadataRequest = settingsStore.get(METADATA_KEY);
    let latestProducts;
    let metadata;
    let invoice;
    let failure;
    let pendingRequests = 2;

    await new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(failure ?? transaction.error ?? new Error("No se pudo guardar la factura."));
        transaction.onerror = () => {
            failure ??= transaction.error ?? new Error("No se pudo guardar la factura.");
        };

        function prepareInvoice() {
            pendingRequests -= 1;
            if (pendingRequests !== 0) {
                return;
            }

            try {
                const productById = new Map(latestProducts.map((product) => [product.id, product]));
                const items = invoiceItems.map((item) => {
                    const product = productById.get(item.productId);
                    if (!product || item.quantity > product.stock) {
                        throw new Error(`No hay suficientes existencias de ${product?.name ?? "un producto"} para emitir la factura.`);
                    }
                    return {
                        productId: product.id,
                        name: product.name,
                        unitPriceCents: Math.round(product.price * 100),
                        quantity: item.quantity,
                    };
                });

                const subtotalCents = items.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);
                const taxCents = Math.round(subtotalCents * taxRate / 100);
                const totalCents = subtotalCents + taxCents;
                const invoiceNumber = metadata.invoiceNumber + 1;
                invoice = {
                    number: String(invoiceNumber).padStart(4, "0"),
                    createdAt: new Date().toISOString(),
                    customer: customerNameInput.value.trim(),
                    items,
                    bcvRate,
                    subtotalCents,
                    taxCents,
                    totalCents,
                    totalBsCents: Math.round(totalCents * bcvRate),
                };

                for (const item of items) {
                    const product = productById.get(item.productId);
                    product.stock -= item.quantity;
                    productStore.put(product);
                }
                invoiceStore.add(invoice);
                settingsStore.put({
                    key: METADATA_KEY,
                    initialized: true,
                    invoiceNumber,
                    lastInvoice: invoice,
                });
            } catch (error) {
                failure = error;
                transaction.abort();
            }
        }

        productRequest.onsuccess = () => {
            latestProducts = productRequest.result;
            prepareInvoice();
        };
        metadataRequest.onsuccess = () => {
            metadata = metadataRequest.result;
            if (!metadata?.initialized) {
                failure = new Error("No se encontró la configuración de la base de datos.");
                transaction.abort();
                return;
            }
            prepareInvoice();
        };
        productRequest.onerror = () => {
            failure = productRequest.error ?? new Error("No se pudo consultar el inventario.");
            transaction.abort();
        };
        metadataRequest.onerror = () => {
            failure = metadataRequest.error ?? new Error("No se pudo consultar el número de factura.");
            transaction.abort();
        };
    }).then(async () => {
        state.products = await requestResult(database.transaction("products", "readonly").objectStore("products").getAll());
        state.invoiceNumber = Number(invoice.number);
        state.lastInvoice = invoice;
        invoiceItems = [];
        customerNameInput.value = "";
        renderInventory();
        renderInvoiceDraft();
        renderIssuedInvoice(invoice);
        setStatus("Factura emitida y existencias actualizadas.", true);
    }).catch((error) => {
        console.error("No se pudo emitir la factura:", error);
        setStatus(error.message || "No se pudo guardar la factura en la base de datos.");
        renderInventory();
        renderInvoiceDraft();
    }).finally(() => {
        issueInvoiceButton.disabled = !appReady || invoiceItems.length === 0;
    });
}

issueInvoiceButton.addEventListener("click", issueInvoice);
document.querySelector("#print-invoice").addEventListener("click", () => window.print());

async function startApp() {
    setAppReady(false);
    setStatus("Conectando con la base de datos…");

    try {
        database = await openDatabase();
        await initializeDatabase(database);
        state = await loadStateFromDatabase(database);
        setAppReady(true);
        renderInventory();
        renderInvoiceDraft();
        renderIssuedInvoice(state.lastInvoice);
        setStatus("Base de datos lista.", true);
    } catch (error) {
        console.error("No se pudo iniciar la base de datos:", error);
        setStatus(error.message || "No se pudo iniciar la base de datos.");
    }
}

startApp();
