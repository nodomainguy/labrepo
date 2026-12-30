import { Router } from 'express';
import { getDb } from '../db/runtime.js';
import { friendships, users } from '../db/schema.js';
import { eq, or, and, inArray } from 'drizzle-orm';
import { getAuthProvider } from '../auth/resolver.js';
import { getIo } from '../socket.js';

export const friendRoutes = Router();

// Get public profile for a user
friendRoutes.get('/api/users/:id', async (req, res) => {
  try {
    const provider = await getAuthProvider();
    const user = await provider.getUserById(req.params.id);
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    const isAdmin = await provider.isAdmin(user.id, user);
    res.json({
      id: user.id,
      username: user.username,
      avatar: user.avatarUrl,
      isAdmin,
    });
  } catch (err: any) {
    res.status(404).json({ error: 'User not found' });
  }
});

friendRoutes.get('/api/friends', async (req, res) => {
  const db = getDb();
  const userId = req.userId!;

  try {
    const userFriendships = await db
      .select()
      .from(friendships)
      .where(or(eq(friendships.requesterId, userId), eq(friendships.receiverId, userId)));

    const friendIds = new Set<string>();
    for (const f of userFriendships) {
      if (f.requesterId !== userId) friendIds.add(f.requesterId);
      if (f.receiverId !== userId) friendIds.add(f.receiverId);
    }

    const friendsData: Record<string, { username: string, avatar: string, bio: string, isAdmin?: boolean }> = {};
    
    if (friendIds.size > 0) {
      const friendIdsArray = Array.from(friendIds);
      const provider = await getAuthProvider();
      
      // Fetch auth profiles
      const authUsers = await provider.getUsersByIds(friendIdsArray);
      
      // Fetch DB bios
      const dbUsers = await db.select({ authId: users.authId, bio: users.bio })
        .from(users)
        .where(inArray(users.authId, friendIdsArray));

      const bioMap = new Map(dbUsers.map(u => [u.authId, u.bio || '']));

      for (const au of authUsers) {
        const isAdmin = await provider.isAdmin(au.id, au);
        friendsData[au.id] = { 
          username: au.username,
          avatar: au.avatarUrl,
          bio: bioMap.get(au.id) || '',
          isAdmin
        };
      }
    }

    const formattedFriendships = userFriendships.map(f => {
      const isRequester = f.requesterId === userId;
      const otherId = isRequester ? f.receiverId : f.requesterId;
      return {
        id: f.id,
        friendId: otherId,
        username: friendsData[otherId]?.username || 'Unknown User',
        avatar: friendsData[otherId]?.avatar || '',
        bio: friendsData[otherId]?.bio || '',
        isAdmin: friendsData[otherId]?.isAdmin || false,
        status: f.status,
        isOutgoing: isRequester,
        createdAt: f.createdAt,
      };
    });

    res.json({ friendships: formattedFriendships });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch friends', details: err.message });
  }
});



// Discover users via fuzzy search
friendRoutes.get('/api/friends/discover', async (req, res) => {
  const query = req.query.q as string;

  try {
    const db = getDb();
    const userId = req.userId!;

    const provider = await getAuthProvider();
    const limit = !query || query.length < 2 ? 50 : 20;
    const discoveredUsers = await provider.listUsers({
      query: query && query.length >= 2 ? query : undefined,
      limit,
    });

    // Exclude self
    const filteredUsers = discoveredUsers.filter(u => u.id !== userId);

    if (filteredUsers.length === 0) {
      return res.json({ users: [] });
    }

    const userIds = filteredUsers.map(u => u.id);

    // Fetch bios
    const dbUsers = await db.select({ authId: users.authId, bio: users.bio })
      .from(users)
      .where(inArray(users.authId, userIds));
    const bioMap = new Map(dbUsers.map(u => [u.authId, u.bio || '']));

    // Get current friendships
    const userFriendships = await db
      .select()
      .from(friendships)
      .where(or(eq(friendships.requesterId, userId), eq(friendships.receiverId, userId)));

    const friendshipMap = new Map();
    for (const f of userFriendships) {
      const otherId = f.requesterId === userId ? f.receiverId : f.requesterId;
      friendshipMap.set(otherId, f);
    }

    const result = await Promise.all(filteredUsers.map(async u => {
      const existing = friendshipMap.get(u.id);
      const isAdmin = await provider.isAdmin(u.id, u);
      return {
        id: u.id,
        username: u.username,
        avatar: u.avatarUrl,
        bio: bioMap.get(u.id) || '',
        isAdmin,
        friendshipStatus: existing ? existing.status : 'none',
        isOutgoing: existing ? existing.requesterId === userId : false
      };
    }));

    res.json({ users: result });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to discover users', details: err.message });
  }
});

// Send a friend request
friendRoutes.post('/api/friends/request', async (req, res) => {
  const db = getDb();
  const userId = req.userId!;
  // Accept provider-agnostic targetUserId/userId, with fallback to legacy clerkId
  const targetUserId = (req.body?.targetUserId || req.body?.userId || req.body?.clerkId) as string | undefined;

  if (!targetUserId) return res.status(400).json({ error: 'Missing targetUserId' });
  if (targetUserId === userId) return res.status(400).json({ error: 'Cannot send request to yourself' });

  try {
    const [existing] = await db
      .select()
      .from(friendships)
      .where(
        or(
          and(eq(friendships.requesterId, userId), eq(friendships.receiverId, targetUserId)),
          and(eq(friendships.requesterId, targetUserId), eq(friendships.receiverId, userId))
        )
      )
      .limit(1);

    if (existing) return res.status(400).json({ error: 'Friendship or request already exists' });

    const [newRequest] = await db.insert(friendships).values({
      requesterId: userId,
      receiverId: targetUserId,
      status: 'pending',
    }).returning();

    try {
      getIo().to(targetUserId).emit('friend_request', newRequest);
    } catch (e) {
      console.warn('Failed to emit friend_request', e);
    }

    res.status(201).json({ success: true, friendship: newRequest });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to send request', details: err.message });
  }
});

// Accept a friend request
friendRoutes.post('/api/friends/:id/accept', async (req, res) => {
  const db = getDb();
  const userId = req.userId!;
  const friendshipId = parseInt(req.params.id, 10);

  if (isNaN(friendshipId)) return res.status(400).json({ error: 'Invalid friendship ID' });

  try {
    const [friendship] = await db
      .select()
      .from(friendships)
      .where(and(eq(friendships.id, friendshipId), eq(friendships.receiverId, userId)))
      .limit(1);

    if (!friendship) return res.status(404).json({ error: 'Friend request not found or you are not the receiver' });
    if (friendship.status !== 'pending') return res.status(400).json({ error: 'Request is not pending' });

    await db.update(friendships).set({ status: 'accepted', updatedAt: new Date().toISOString() }).where(eq(friendships.id, friendshipId));
    
    try {
      getIo().to(friendship.requesterId).emit('friend_accepted', friendship);
    } catch (e) {
      console.warn('Failed to emit friend_accepted', e);
    }
    
    res.json({ success: true, message: 'Friend request accepted' });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to accept request', details: err.message });
  }
});

// Cancel request, reject, or remove friend
friendRoutes.delete('/api/friends/:id', async (req, res) => {
  const db = getDb();
  const userId = req.userId!;
  const friendshipId = parseInt(req.params.id, 10);

  if (isNaN(friendshipId)) return res.status(400).json({ error: 'Invalid friendship ID' });

  try {
    const [friendship] = await db
      .select()
      .from(friendships)
      .where(eq(friendships.id, friendshipId))
      .limit(1);

    if (!friendship) return res.status(404).json({ error: 'Friendship not found' });
    if (friendship.requesterId !== userId && friendship.receiverId !== userId) return res.status(403).json({ error: 'Not authorized to delete this friendship' });

    await db.delete(friendships).where(eq(friendships.id, friendshipId));
    
    try {
      const otherId = friendship.requesterId === userId ? friendship.receiverId : friendship.requesterId;
      getIo().to(otherId).emit('friend_removed', { friendshipId });
    } catch (e) {
      console.warn('Failed to emit friend_removed', e);
    }

    res.json({ success: true, message: 'Friendship deleted' });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to delete friendship', details: err.message });
  }
});

// Update bio
friendRoutes.post('/api/friends/bio', async (req, res) => {
  const db = getDb();
  const userId = req.userId!;
  const { bio } = req.body;

  try {
    await db.update(users).set({ bio }).where(eq(users.authId, userId));
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to update bio', details: err.message });
  }
});
