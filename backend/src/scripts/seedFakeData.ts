import { PrismaClient } from '@prisma/client'
import { config } from 'dotenv'

config({ path: '.env' })

const prisma = new PrismaClient()

const ACTIVE_ORDER_STATUSES = ['Pending', 'Processing', 'Delivered'] as const
const ORDER_STATUSES = ['Pending', 'Processing', 'Delivered', 'Paid', 'Rejected'] as const

const DISH_NAMES = [
  'Bún bò đặc biệt',
  'Cơm gà sốt nấm',
  'Mì xào hải sản',
  'Bò lúc lắc khoai tây',
  'Cá hồi áp chảo',
  'Lẩu thái mini',
  'Gỏi cuốn tôm thịt',
  'Súp bí đỏ kem tươi',
  'Trà đào cam sả',
  'Matcha latte đá'
]

const GUEST_NAMES = [
  'Nguyễn Minh',
  'Trần Vy',
  'Lê Khang',
  'Phạm An',
  'Hoàng Nam',
  'Bùi Linh'
]

const batchKey = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)

const randomInt = (min: number, max: number) =>
  Math.floor(Math.random() * (max - min + 1)) + min

const pickRandom = <T>(items: T[]) => items[randomInt(0, items.length - 1)]

const pickOrderStatus = () => {
  const roll = randomInt(1, 10)
  if (roll <= 3) return ORDER_STATUSES[0]
  if (roll <= 5) return ORDER_STATUSES[1]
  if (roll <= 7) return ORDER_STATUSES[2]
  if (roll <= 9) return ORDER_STATUSES[3]
  return ORDER_STATUSES[4]
}

const createDishSnapshotAndOrder = async ({
  dishId,
  guestId,
  tableNumber,
  orderHandlerId,
  quantity,
  status
}: {
  dishId: number
  guestId: number
  tableNumber: number
  orderHandlerId: number | null
  quantity: number
  status: (typeof ORDER_STATUSES)[number]
}) => {
  const dish = await prisma.dish.findUniqueOrThrow({
    where: {
      id: dishId
    }
  })

  const affectsStock = status !== 'Rejected'
  if (affectsStock && (dish.status !== 'Available' || dish.quantity < quantity)) {
    return null
  }

  const dishSnapshot = await prisma.dishSnapshot.create({
    data: {
      name: dish.name,
      price: dish.price,
      description: dish.description,
      image: dish.image,
      status: dish.status,
      dishId: dish.id
    }
  })

  if (affectsStock) {
    const nextQuantity = dish.quantity - quantity
    await prisma.dish.update({
      where: {
        id: dish.id
      },
      data: {
        quantity: nextQuantity,
        status: nextQuantity === 0 ? 'Unavailable' : dish.status
      }
    })
  }

  return prisma.order.create({
    data: {
      guestId,
      tableNumber,
      dishSnapshotId: dishSnapshot.id,
      orderHandlerId,
      quantity,
      status
    }
  })
}

const syncTableStatus = async (tableNumber: number) => {
  const activeOrdersCount = await prisma.order.count({
    where: {
      tableNumber,
      status: {
        in: [...ACTIVE_ORDER_STATUSES]
      }
    }
  })

  await prisma.table.update({
    where: {
      number: tableNumber
    },
    data: {
      status: activeOrdersCount > 0 ? 'Reserved' : 'Available'
    }
  })
}

const ensureTables = async () => {
  const tableNumbers = Array.from({ length: 10 }, (_, index) => index + 1)

  await prisma.$transaction(
    tableNumbers.map((tableNumber) =>
      prisma.table.upsert({
        where: {
          number: tableNumber
        },
        update: {},
        create: {
          number: tableNumber,
          capacity: pickRandom([2, 4, 6, 8]),
          token: `fake-table-${tableNumber}`
        }
      })
    )
  )
}

const createFakeDishes = async () => {
  return prisma.$transaction(
    DISH_NAMES.map((name, index) => {
      const defaultQuantity = randomInt(8, 25)
      return prisma.dish.create({
        data: {
          name: `[Fake ${batchKey}] ${name}`,
          price: randomInt(25000, 180000),
          quantity: defaultQuantity,
          defaultQuantity,
          description: `${name} - dữ liệu fake để test danh sách món, order và dashboard.`,
          image: `https://picsum.photos/seed/dish-${batchKey}-${index}/640/480`,
          status: 'Available'
        }
      })
    })
  )
}

const createFakeGuests = async () => {
  const tableNumbers = [1, 2, 3, 4, 5, 6]

  return prisma.$transaction(
    tableNumbers.map((tableNumber, index) =>
      prisma.guest.create({
        data: {
          name: `[Fake ${batchKey}] ${GUEST_NAMES[index]}`,
          tableNumber
        }
      })
    )
  )
}

const main = async () => {
  await ensureTables()

  const account = await prisma.account.findFirst({
    orderBy: {
      id: 'asc'
    }
  })

  const dishes = await createFakeDishes()
  const guests = await createFakeGuests()

  let createdOrders = 0
  const availableDishIds = dishes.map((dish) => dish.id)

  for (const guest of guests) {
    const orderCount = randomInt(2, 4)

    for (let i = 0; i < orderCount; i++) {
      let created = null

      for (const dishId of availableDishIds.sort(() => Math.random() - 0.5)) {
        const status = pickOrderStatus()
        const quantity = randomInt(1, 2)

        created = await createDishSnapshotAndOrder({
          dishId,
          guestId: guest.id,
          tableNumber: guest.tableNumber as number,
          orderHandlerId: account?.id ?? null,
          quantity,
          status
        })

        if (created) {
          createdOrders++
          break
        }
      }
    }

    await syncTableStatus(guest.tableNumber as number)
  }

  const summary = {
    message: 'Fake data created successfully',
    batchKey,
    tablesEnsured: 10,
    dishesCreated: dishes.length,
    guestsCreated: guests.length,
    ordersCreated: createdOrders
  }

  console.log(JSON.stringify(summary, null, 2))
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
